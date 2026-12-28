/**
 * PQ-ZKVote Voter Station — Client-Side Face Capture & Biometric Auth Helper
 * Handles:
 *  - Optional/ephemeral commitment-scoped face enrollment (FR1.5 admin review)
 *  - Option 2B election-scoped voter login enrollment & Step 4 verification gate
 */

const VoterFaceCapture = (() => {
    let _activeStream = null;

    /**
     * Deterministically derive 16-char ephemeral face ID from Poseidon commitment
     * @param {string} commitment
     * @returns {Promise<string>}
     */
    async function deriveFaceId(commitment) {
        if (!commitment) return "";
        try {
            const encoder = new TextEncoder();
            const data = encoder.encode(String(commitment));
            const hashBuffer = await window.crypto.subtle.digest("SHA-256", data);
            const hashArray = Array.from(new Uint8Array(hashBuffer));
            const hashHex = hashArray.map(b => b.toString(16).padStart(2, "0")).join("");
            return hashHex.substring(0, 16);
        } catch (_) {
            let hash = 0;
            const str = String(commitment);
            for (let i = 0; i < str.length; i++) {
                hash = ((hash << 5) - hash) + str.charCodeAt(i);
                hash |= 0;
            }
            return Math.abs(hash).toString(16).padStart(16, "0").substring(0, 16);
        }
    }

    /**
     * Start webcam stream on the given HTMLVideoElement
     * @param {HTMLVideoElement} videoEl
     * @returns {Promise<MediaStream>}
     */
    async function startWebcam(videoEl) {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            throw new Error("Webcam is not supported on this browser (requires localhost or HTTPS)");
        }

        stopWebcam(videoEl);

        try {
            const stream = await navigator.mediaDevices.getUserMedia({
                video: {
                    width: { ideal: 640 },
                    height: { ideal: 480 },
                    facingMode: "user"
                },
                audio: false
            });

            _activeStream = stream;
            videoEl.srcObject = stream;
            videoEl.setAttribute("playsinline", "true");
            videoEl.muted = true;
            await videoEl.play();
            return stream;
        } catch (err) {
            if (err.name === "NotAllowedError" || err.name === "PermissionDeniedError") {
                throw new Error("Camera permission denied. Please allow camera access in browser settings.");
            } else if (err.name === "NotFoundError" || err.name === "DevicesNotFoundError") {
                throw new Error("No camera device found on this system.");
            } else {
                throw new Error("Unable to start camera: " + err.message);
            }
        }
    }

    /**
     * Stop active webcam stream
     * @param {HTMLVideoElement} [videoEl]
     */
    function stopWebcam(videoEl) {
        if (_activeStream) {
            _activeStream.getTracks().forEach(track => track.stop());
            _activeStream = null;
        }
        if (videoEl && videoEl.srcObject) {
            try {
                videoEl.srcObject.getTracks().forEach(track => track.stop());
            } catch (_) {}
            videoEl.srcObject = null;
        }
    }

    /**
     * Capture single frame as base64 JPEG data URL
     * @param {HTMLVideoElement} videoEl
     * @returns {string} base64 data URL
     */
    function captureFrame(videoEl) {
        const width = videoEl.videoWidth || 640;
        const height = videoEl.videoHeight || 480;

        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;

        const ctx = canvas.getContext("2d");
        ctx.drawImage(videoEl, 0, 0, width, height);

        return canvas.toDataURL("image/jpeg", 0.88);
    }

    function sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    /**
     * Capture multiple burst frames for face-service FaceNet enrollment
     * @param {HTMLVideoElement} videoEl
     * @param {number} [count=5]
     * @param {number} [intervalMs=700]
     * @param {function} [onProgress]
     * @returns {Promise<string[]>}
     */
    async function captureEnrollmentBurst(videoEl, count = 5, intervalMs = 700, onProgress = null) {
        const images = [];

        for (let i = 0; i < count; i++) {
            if (onProgress) {
                onProgress(i + 1, count);
            }
            images.push(captureFrame(videoEl));
            if (i < count - 1) {
                await sleep(intervalMs);
            }
        }

        return images;
    }

    /**
     * Capture a short live verification burst (~1.4s) for eye-blink anti-spoofing
     * @param {HTMLVideoElement} videoEl
     * @param {number} [count=6]
     * @param {number} [intervalMs=280]
     * @param {function} [onProgress]
     * @returns {Promise<{ image: string, prev_image: string, frames: string[] }>}
     */
    async function captureVerificationBurst(videoEl, count = 6, intervalMs = 280, onProgress = null) {
        const frames = [];
        for (let i = 0; i < count; i++) {
            if (onProgress) {
                onProgress(i + 1, count);
            }
            frames.push(captureFrame(videoEl));
            if (i < count - 1) {
                await sleep(intervalMs);
            }
        }
        return {
            prev_image: frames[0],
            image: frames[frames.length - 1],
            frames
        };
    }

    /**
     * Submit captured face images to registrar for ephemeral FR1.5 review enrollment
     * @param {string} registrarUrl
     * @param {string} faceId
     * @param {string[]} images
     */
    async function enrollVoterFace(registrarUrl, faceId, images) {
        const res = await fetch(`${registrarUrl}/voter-face/enroll`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ face_id: faceId, images })
        });
        return await res.json();
    }

    /**
     * Option 2B: Enroll voter portal login biometric profile (election + voter_id scoped)
     * @param {string} registrarUrl
     * @param {string} electionId
     * @param {string} voterId
     * @param {string[]} images
     */
    async function enrollVoterAuthFace(registrarUrl, electionId, voterId, images) {
        const res = await fetch(`${registrarUrl}/voter-auth/enroll`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ election_id: electionId, voter_id: voterId, images })
        });
        return await res.json();
    }

    /**
     * Option 2B: Check whether voter portal biometric login profile is enrolled
     * @param {string} registrarUrl
     * @param {string} electionId
     * @param {string} voterId
     */
    async function checkVoterAuthProfile(registrarUrl, electionId, voterId) {
        try {
            const res = await fetch(
                `${registrarUrl}/voter-auth/profile/${encodeURIComponent(electionId)}/${encodeURIComponent(voterId)}`
            );
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                return {
                    enrolled: false,
                    offline: data.offline !== undefined ? data.offline : res.status >= 500,
                    error: data.error || `HTTP ${res.status}`
                };
            }
            return data;
        } catch (err) {
            return {
                enrolled: false,
                offline: true,
                error: "Unable to reach Registrar/Face service: " + err.message
            };
        }
    }

    /**
     * Option 2B: Verify live voter face before unlocking Step 4 ballot
     * @param {string} registrarUrl
     * @param {{ electionId: string, voterId: string, image: string, prevImage?: string, frames?: string[] }} params
     */
    async function verifyVoterAuthFace(registrarUrl, { electionId, voterId, image, prevImage, frames }) {
        const res = await fetch(`${registrarUrl}/voter-auth/verify`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                election_id: electionId,
                voter_id: voterId,
                image,
                prev_image: prevImage,
                frames
            })
        });
        return await res.json();
    }

    return {
        deriveFaceId,
        startWebcam,
        stopWebcam,
        captureFrame,
        captureEnrollmentBurst,
        captureVerificationBurst,
        enrollVoterFace,
        enrollVoterAuthFace,
        checkVoterAuthProfile,
        verifyVoterAuthFace
    };
})();
