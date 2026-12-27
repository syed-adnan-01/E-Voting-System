"""
Face Verification Router
========================
Endpoints:
  POST /face/verify               - 1:N Identification (matches image against all enrolled profiles)
  POST /face/verify/{subject_id}  - 1:1 Verification (verifies image against a specific subject)
"""

import base64
import logging
from typing import List, Optional, Tuple

import numpy as np
import torch
from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel

from core.detection import detect_and_align, detect_landmarks_only
from core.facenet_model import get_device, get_model
from core.liveness import check_eye_blink_liveness, check_liveness
from core.preprocessing import preprocess_face
from core.recognition import (
    get_match_threshold,
    identify_face_1toN,
    set_match_threshold,
    verify_face_1to1,
)

logger = logging.getLogger("face-service.verify")

router = APIRouter()


class VerifyRequest(BaseModel):
    """Request body containing captured image frame(s)."""
    image: Optional[str] = None          # base64 encoded image string (current/anchor frame)
    prev_image: Optional[str] = None     # optional previous frame for dual-frame eye blink check
    frames: Optional[List[str]] = None   # optional multi-frame burst (~1.5s) for reliable blink capture
    subject_id: Optional[str] = None     # optional subject ID for 1:1 check


class VerifyResponse(BaseModel):
    matched: bool
    subject_id: Optional[str] = None
    subject_id_str: Optional[str] = None
    similarity: float
    distance: float
    confidence: float
    message: str


def _decode_base64(b64_string: str) -> np.ndarray:
    import cv2

    if "," in b64_string:
        b64_string = b64_string.split(",", 1)[1]
    img_bytes = base64.b64decode(b64_string)
    img_array = np.frombuffer(img_bytes, dtype=np.uint8)
    img = cv2.imdecode(img_array, cv2.IMREAD_COLOR)
    if img is None:
        raise ValueError("Invalid image data. Could not decode base64.")
    return img


def _collect_decoded_frames(body: VerifyRequest) -> List[np.ndarray]:
    """Decode incoming frames from `frames` burst or `(prev_image, image)` pair."""
    raw_frames: List[str] = []
    if body.frames:
        raw_frames.extend([f for f in body.frames if f])
    if body.prev_image and body.prev_image not in raw_frames:
        raw_frames.insert(0, body.prev_image)
    if body.image and body.image not in raw_frames:
        raw_frames.append(body.image)

    if not raw_frames:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="No image provided for verification.",
        )

    decoded: List[np.ndarray] = []
    last_decode_err: Optional[str] = None
    for b64 in raw_frames:
        try:
            decoded.append(_decode_base64(b64))
        except Exception as exc:
            last_decode_err = str(exc)

    if not decoded:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=last_decode_err or "Invalid image data. Could not decode base64.",
        )
    return decoded


def _select_anchor_frame(
    decoded_frames: List[np.ndarray],
) -> Tuple[int, np.ndarray, torch.Tensor, Optional[np.ndarray]]:
    """
    Pick the first frame in the burst that passes quality + single-face detection + liveness.
    Prefer outer frames first (usually eyes-open) before middle frames.
    """
    from core.quality import check_image_quality

    n = len(decoded_frames)
    candidate_indices = [0] + ([n - 1] if n > 1 else []) + list(range(1, max(1, n - 1)))
    seen = set()
    ordered_indices = []
    for idx in candidate_indices:
        if idx not in seen:
            seen.add(idx)
            ordered_indices.append(idx)

    last_error = "No usable face frame found."
    for idx in ordered_indices:
        img = decoded_frames[idx]
        quality_ok, quality_reason = check_image_quality(img)
        if not quality_ok:
            last_error = f"Image quality issue: {quality_reason}"
            continue

        try:
            face_tensor, landmarks = detect_and_align(img)
        except ValueError as ve:
            last_error = str(ve)
            continue

        is_live, _, spoof_reason = check_liveness(img, landmarks)
        if not is_live:
            last_error = f"Anti-spoofing check failed: {spoof_reason}"
            continue

        return idx, img, face_tensor, landmarks

    raise HTTPException(
        status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
        detail=last_error,
    )


def _verify_burst_blink_liveness(
    decoded_frames: List[np.ndarray],
    anchor_idx: int,
    anchor_img: np.ndarray,
    anchor_landmarks: Optional[np.ndarray],
) -> None:
    """
    Require at least two frames and verify an authentic eye blink occurs across
    at least one pair in the burst (or between prev_image and image).
    """
    if len(decoded_frames) < 2:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Anti-spoofing check failed: Multi-frame camera stream required for eye blink verification.",
        )

    landmarks_cache = {anchor_idx: anchor_landmarks}
    other_indices = [i for i in range(len(decoded_frames)) if i != anchor_idx]

    last_reason = "Eye blink required: Static photo detected (no eye blink detected across frames)."
    for other_idx in other_indices:
        other_img = decoded_frames[other_idx]
        if other_idx not in landmarks_cache:
            try:
                lm, _ = detect_landmarks_only(other_img)
                landmarks_cache[other_idx] = lm
            except Exception as exc:
                logger.warning(f"Landmark detection error on frame {other_idx}: {exc}")
                landmarks_cache[other_idx] = None

        if landmarks_cache[other_idx] is None:
            last_reason = "Face left frame during liveness scan. Please keep your face centered and blink naturally."
            continue

        is_blink_live, _, blink_reason = check_eye_blink_liveness(
            anchor_img,
            other_img,
            anchor_landmarks,
            landmarks_cache[other_idx],
        )
        if is_blink_live:
            return
        last_reason = blink_reason

    raise HTTPException(
        status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
        detail=f"Anti-spoofing check failed: {last_reason}",
    )


@router.post(
    "/verify",
    response_model=VerifyResponse,
    status_code=status.HTTP_200_OK,
    summary="1:N Face Recognition (Auto-identify subject from image)",
)
async def verify_face_1toN_endpoint(body: VerifyRequest):
    # 1. Decode incoming frame(s)
    decoded_frames = _collect_decoded_frames(body)

    # 2. Pick clean anchor frame (quality + MTCNN single-face + geometry check)
    anchor_idx, anchor_img, face_tensor, anchor_landmarks = _select_anchor_frame(decoded_frames)

    # 3. Eye-blink anti-spoofing liveness check across burst / dual frames
    _verify_burst_blink_liveness(decoded_frames, anchor_idx, anchor_img, anchor_landmarks)

    # 4. Preprocess & compute 512-dim FaceNet embedding
    with torch.inference_mode():
        model = get_model()
        device = get_device()
        face_tensor = preprocess_face(face_tensor)
        embedding = model(face_tensor.unsqueeze(0).to(device))
        query_emb = embedding.detach().cpu().numpy().flatten().tolist()

    # 5. Perform 1:1 or 1:N matching
    if body.subject_id:
        result = verify_face_1to1(query_emb, body.subject_id)
    else:
        match = identify_face_1toN(query_emb)
        result = match if match else {
            "matched": False,
            "subject_id": None,
            "subject_id_str": None,
            "similarity": 0.0,
            "distance": 1.0,
            "confidence": 0.0,
        }

    if result["matched"]:
        msg = f"Face verified successfully! Matched {result.get('subject_id_str') or result['subject_id']} ({result['confidence']}% match)."
        logger.info(f"Verification SUCCESS — {result['subject_id']} ({result['confidence']}%)")
    else:
        msg = "Face not recognized. Please ensure you are enrolled and face the camera directly."
        logger.warning("Verification FAILED — No matching profile found")

    return VerifyResponse(
        matched=result["matched"],
        subject_id=result.get("subject_id"),
        subject_id_str=result.get("subject_id_str"),
        similarity=result.get("similarity", 0.0),
        distance=result.get("distance", 1.0),
        confidence=result.get("confidence", 0.0),
        message=msg,
    )


@router.post(
    "/verify/{subject_id}",
    response_model=VerifyResponse,
    status_code=status.HTTP_200_OK,
    summary="1:1 Face Verification against a specific subject",
)
async def verify_face_1to1_endpoint(subject_id: str, body: VerifyRequest):
    body.subject_id = subject_id
    return await verify_face_1toN_endpoint(body)


class ThresholdRequest(BaseModel):
    threshold: float


@router.get("/threshold", summary="Get current face recognition similarity threshold")
async def get_threshold_endpoint():
    return {"threshold": get_match_threshold()}


@router.post("/threshold", summary="Update face recognition similarity threshold")
async def update_threshold_endpoint(body: ThresholdRequest):
    new_val = set_match_threshold(body.threshold)
    return {"success": True, "threshold": new_val, "message": f"Match threshold updated to {new_val}"}
