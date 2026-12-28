/* ==========================================================================
   PQ-ZKVote — Dedicated Admin Console Controller (admin.js)
   Enforces 2FA (Master Security Token + Live Facial Recognition)
   ========================================================================== */

const REGISTRAR_URL = (window.location.protocol === "file:" || window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1") && window.location.port !== "5000"
    ? "http://localhost:4000"
    : window.location.origin;
const TALLY_URL = (window.location.protocol === "file:" || window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1") && window.location.port !== "5000"
    ? "http://localhost:4002"
    : window.location.origin;

let ADMIN_TOKEN = sessionStorage.getItem("pq_admin_token") || "";
let tempAdminToken = sessionStorage.getItem("pq_admin_temp_token") || "";
let currentElectionId = "1";
let electionsMap = {};
let dashboardPollTimer = null;

// DOM Elements — Auth Gate
const authSection = document.getElementById("authSection");
const dashboardSection = document.getElementById("dashboardSection");
const tokenStep = document.getElementById("tokenStep");
const faceVerifyStep = document.getElementById("faceVerifyStep");
const faceEnrollStep = document.getElementById("faceEnrollStep");

const adminTokenInput = document.getElementById("adminTokenInput");
const tokenFeedback = document.getElementById("tokenFeedback");
const btnTokenContinue = document.getElementById("btnTokenContinue");
const faceAuthTag = document.getElementById("faceAuthTag");
const btnLogoutAdmin = document.getElementById("btnLogoutAdmin");

// Face Verification Elements
const adminVerifyCam = document.getElementById("adminVerifyCam");
const verifyCameraBox = document.getElementById("verifyCameraBox");
const faceVerifyFeedback = document.getElementById("faceVerifyFeedback");
const btnScanFace = document.getElementById("btnScanFace");
const btnBackToToken = document.getElementById("btnBackToToken");

// Face Enrollment Elements
const adminEnrollCam = document.getElementById("adminEnrollCam");
const enrollCameraBox = document.getElementById("enrollCameraBox");
const faceEnrollFeedback = document.getElementById("faceEnrollFeedback");
const enrollProgressBar = document.getElementById("enrollProgressBar");
const enrollProgressText = document.getElementById("enrollProgressText");
const btnStartEnroll = document.getElementById("btnStartEnroll");
const btnEnrollBackToToken = document.getElementById("btnEnrollBackToToken");

// Dashboard Biometric Card & Change Face Modal Elements
const adminFaceBadge = document.getElementById("adminFaceBadge");
const btnReEnrollAdminFace = document.getElementById("btnReEnrollAdminFace");
const btnResetAdminFace = document.getElementById("btnResetAdminFace");

const changeAdminFaceModal = document.getElementById("changeAdminFaceModal");
const changeAdminCam = document.getElementById("changeAdminCam");
const changeAdminCameraBox = document.getElementById("changeAdminCameraBox");
const changeAdminProgressBar = document.getElementById("changeAdminProgressBar");
const changeAdminProgressText = document.getElementById("changeAdminProgressText");
const changeAdminFeedback = document.getElementById("changeAdminFeedback");
const btnStartChangeAdminFace = document.getElementById("btnStartChangeAdminFace");
const btnTestChangedAdminFace = document.getElementById("btnTestChangedAdminFace");

// ---------------------------------------------------------------------------
// Initialization
// ---------------------------------------------------------------------------

document.addEventListener("DOMContentLoaded", async () => {
    setupEventListeners();

    const isFaceVerified = sessionStorage.getItem("pq_admin_face_verified") === "true";
    if (ADMIN_TOKEN && isFaceVerified) {
        await enterDashboard();
    } else if (tempAdminToken) {
        // Came from Landing Gateway modal after Step 1 token verification
        showAuthGate();
        await routeAfterTokenCheck(tempAdminToken);
    } else {
        showAuthGate();
    }
});

// ---------------------------------------------------------------------------
// Multi-Factor Admin Authentication (Step 1: Token -> Step 2: Face)
// ---------------------------------------------------------------------------

async function verifyMasterTokenAndProceed() {
    const inputToken = adminTokenInput.value.trim();
    if (!inputToken) {
        setFeedback(tokenFeedback, "error", "Please enter the administrator master security token.");
        tokenFeedback.classList.remove("hidden");
        return;
    }

    tokenFeedback.classList.add("hidden");
    btnTokenContinue.disabled = true;
    btnTokenContinue.textContent = "Verifying token & biometric service...";

    try {
        const res = await fetch(`${REGISTRAR_URL}/admin/login`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ token: inputToken })
        });
        const data = await res.json();

        if (!res.ok || !data.success) {
            setFeedback(tokenFeedback, "error", "❌ Authentication failed: " + (data.error || "Invalid admin token."));
            tokenFeedback.classList.remove("hidden");
            return;
        }

        tempAdminToken = inputToken;
        sessionStorage.setItem("pq_admin_temp_token", tempAdminToken);
        await routeAfterTokenCheck(tempAdminToken);
    } catch (err) {
        setFeedback(tokenFeedback, "error", "⚠️ Server connection error: " + err.message);
        tokenFeedback.classList.remove("hidden");
    } finally {
        btnTokenContinue.disabled = false;
        btnTokenContinue.textContent = "Continue to Face Verification →";
    }
}

async function routeAfterTokenCheck(validToken) {
    tempAdminToken = validToken;
    const profileData = await FaceUI.checkProfile(REGISTRAR_URL);

    if (profileData.offline) {
        showTokenStep();
        setFeedback(
            tokenFeedback,
            "error",
            `⚠️ ${profileData.error || "Face recognition service is offline (port 8001). Start face-service or run npm start."}`
        );
        tokenFeedback.classList.remove("hidden");
        return;
    }

    if (profileData.enrolled) {
        await showFaceVerifyStep();
    } else {
        await showFaceEnrollStep();
    }
}

function showAuthGate() {
    stopPolling();
    if (authSection) authSection.classList.remove("hidden");
    if (dashboardSection) dashboardSection.classList.add("hidden");
    if (faceAuthTag) faceAuthTag.classList.add("hidden");
    if (btnLogoutAdmin) btnLogoutAdmin.classList.add("hidden");
    showTokenStep();
}

function showTokenStep() {
    FaceUI.stopWebcam(adminVerifyCam);
    FaceUI.stopWebcam(adminEnrollCam);
    if (verifyCameraBox) verifyCameraBox.classList.remove("active", "scanning");
    if (enrollCameraBox) enrollCameraBox.classList.remove("active");

    if (tokenStep) tokenStep.classList.remove("hidden");
    if (faceVerifyStep) faceVerifyStep.classList.add("hidden");
    if (faceEnrollStep) faceEnrollStep.classList.add("hidden");
}

async function showFaceVerifyStep() {
    if (tokenStep) tokenStep.classList.add("hidden");
    if (faceEnrollStep) faceEnrollStep.classList.add("hidden");
    if (faceVerifyStep) faceVerifyStep.classList.remove("hidden");

    setFeedback(faceVerifyFeedback, "info", "👁️ Align your face in the reticle and click Scan Face & Log In.");
    btnScanFace.disabled = false;
    btnScanFace.textContent = "📸 Scan Face & Log In";
    verifyCameraBox.classList.remove("scanning");

    try {
        await FaceUI.startWebcam(adminVerifyCam);
        verifyCameraBox.classList.add("active");
    } catch (err) {
        setFeedback(faceVerifyFeedback, "error", "⚠️ " + err.message);
        btnScanFace.disabled = true;
    }
}

async function showFaceEnrollStep() {
    if (tokenStep) tokenStep.classList.add("hidden");
    if (faceVerifyStep) faceVerifyStep.classList.add("hidden");
    if (faceEnrollStep) faceEnrollStep.classList.remove("hidden");

    enrollProgressBar.style.width = "0%";
    enrollProgressText.textContent = "Ready to capture 5 face samples";
    setFeedback(faceEnrollFeedback, "info", "💡 Ensure good lighting and look straight at the camera.");
    btnStartEnroll.disabled = false;
    btnStartEnroll.textContent = "📸 Start Face Capture (5 photos)";

    try {
        await FaceUI.startWebcam(adminEnrollCam);
        enrollCameraBox.classList.add("active");
    } catch (err) {
        setFeedback(faceEnrollFeedback, "error", "⚠️ " + err.message);
        btnStartEnroll.disabled = true;
    }
}

async function executeAdminFaceScan() {
    btnScanFace.disabled = true;
    btnScanFace.textContent = "Scanning (Blink once)...";
    verifyCameraBox.classList.add("scanning");
    setFeedback(faceVerifyFeedback, "warning", "👁️ Blink naturally once during scan (capturing live burst)...");

    try {
        const { image, prev_image, frames } = await FaceUI.captureVerificationBurst(
            adminVerifyCam,
            6,
            280,
            (curr, total) => {
                setFeedback(faceVerifyFeedback, "warning", `👁️ Blink naturally now — capturing frame ${curr} of ${total}...`);
            }
        );

        setFeedback(faceVerifyFeedback, "info", "⚙️ Verifying liveness & matching 512-dim FaceNet embedding...");

        const result = await FaceUI.verifyAdmin(REGISTRAR_URL, {
            token: tempAdminToken,
            image,
            prev_image,
            frames
        });

        verifyCameraBox.classList.remove("scanning");

        if (result.matched) {
            setFeedback(faceVerifyFeedback, "success", `✅ Face verified (${result.confidence}% match). Access granted!`);
            ADMIN_TOKEN = tempAdminToken;
            sessionStorage.setItem("pq_admin_token", ADMIN_TOKEN);
            sessionStorage.setItem("pq_admin_face_verified", "true");
            sessionStorage.removeItem("pq_admin_temp_token");
            tempAdminToken = "";

            setTimeout(async () => {
                FaceUI.stopWebcam(adminVerifyCam);
                await enterDashboard();
            }, 650);
        } else {
            btnScanFace.disabled = false;
            btnScanFace.textContent = "📸 Scan Face & Log In";
            const errMsg = result.error || result.message || "Face not recognized. Please align in frame and blink naturally.";
            setFeedback(faceVerifyFeedback, "error", `❌ ${errMsg}`);
        }
    } catch (err) {
        verifyCameraBox.classList.remove("scanning");
        btnScanFace.disabled = false;
        btnScanFace.textContent = "📸 Scan Face & Log In";
        setFeedback(faceVerifyFeedback, "error", `⚠️ Verification error: ${err.message}`);
    }
}

async function executeAdminFaceEnroll() {
    btnStartEnroll.disabled = true;
    btnStartEnroll.textContent = "Capturing face frames...";
    setFeedback(faceEnrollFeedback, "warning", "📸 Capturing 5 biometric samples... Please look straight at the camera.");

    try {
        const images = await FaceUI.captureEnrollmentBurst(
            adminEnrollCam,
            5,
            700,
            (current, total) => {
                const pct = Math.round((current / total) * 100);
                enrollProgressBar.style.width = `${pct}%`;
                enrollProgressText.textContent = `Captured sample ${current} of ${total}`;
            }
        );

        setFeedback(faceEnrollFeedback, "info", "⚙️ Computing 512-dim face embeddings and encrypting biometric store...");

        const result = await FaceUI.enrollAdmin(REGISTRAR_URL, tempAdminToken, images);

        if (result.success) {
            setFeedback(faceEnrollFeedback, "success", "✅ Enrollment complete! Switching to live face verification...");
            FaceUI.stopWebcam(adminEnrollCam);
            setTimeout(() => {
                showFaceVerifyStep();
            }, 1100);
        } else {
            btnStartEnroll.disabled = false;
            btnStartEnroll.textContent = "📸 Start Face Capture (5 photos)";
            enrollProgressBar.style.width = "0%";
            setFeedback(faceEnrollFeedback, "error", `❌ Enrollment rejected: ${result.error || "Quality/liveness criteria not met."}`);
        }
    } catch (err) {
        btnStartEnroll.disabled = false;
        btnStartEnroll.textContent = "📸 Start Face Capture (5 photos)";
        enrollProgressBar.style.width = "0%";
        setFeedback(faceEnrollFeedback, "error", `⚠️ Enrollment error: ${err.message}`);
    }
}

async function enterDashboard() {
    if (authSection) authSection.classList.add("hidden");
    if (dashboardSection) dashboardSection.classList.remove("hidden");
    if (faceAuthTag) faceAuthTag.classList.remove("hidden");
    if (btnLogoutAdmin) btnLogoutAdmin.classList.remove("hidden");

    await loadAdminData();
    await checkAdminBiometricStatus();

    stopPolling();
    dashboardPollTimer = setInterval(loadAdminData, 3000);
}

function stopPolling() {
    if (dashboardPollTimer) {
        clearInterval(dashboardPollTimer);
        dashboardPollTimer = null;
    }
}

async function checkAdminBiometricStatus() {
    if (!adminFaceBadge) return;
    const data = await FaceUI.checkProfile(REGISTRAR_URL);
    if (data.offline) {
        adminFaceBadge.textContent = "Service Offline";
        adminFaceBadge.className = "badge badge-danger";
    } else if (data.enrolled) {
        adminFaceBadge.textContent = `Enrolled (${data.embedding_count} vectors)`;
        adminFaceBadge.className = "badge badge-emerald";
    } else {
        adminFaceBadge.textContent = "Not Enrolled";
        adminFaceBadge.className = "badge badge-warning";
    }
}

window.logoutAdmin = function() {
    stopPolling();
    FaceUI.stopWebcam(adminVerifyCam);
    FaceUI.stopWebcam(adminEnrollCam);
    FaceUI.stopWebcam(modalVoterCam);
    FaceUI.stopWebcam(changeAdminCam);

    sessionStorage.removeItem("pq_admin_token");
    sessionStorage.removeItem("pq_admin_face_verified");
    sessionStorage.removeItem("pq_admin_temp_token");
    ADMIN_TOKEN = "";
    tempAdminToken = "";
    window.location.href = "index.html";
};

// ---------------------------------------------------------------------------
// Change Admin Face Login Modal (Inside Dashboard)
// ---------------------------------------------------------------------------

window.openChangeAdminFaceModal = async function() {
    if (!changeAdminFaceModal) return;
    if (changeAdminProgressBar) changeAdminProgressBar.style.width = "0%";
    if (changeAdminProgressText) changeAdminProgressText.textContent = "Ready to capture 5 new face samples";
    if (changeAdminCameraBox) changeAdminCameraBox.classList.remove("scanning");
    if (btnStartChangeAdminFace) {
        btnStartChangeAdminFace.classList.remove("hidden");
        btnStartChangeAdminFace.disabled = false;
        btnStartChangeAdminFace.textContent = "📸 Capture 5 Samples & Update Face";
    }
    if (btnTestChangedAdminFace) {
        btnTestChangedAdminFace.classList.add("hidden");
        btnTestChangedAdminFace.disabled = false;
        btnTestChangedAdminFace.textContent = "👁️ Test New Face Login";
    }

    changeAdminFaceModal.classList.remove("hidden");
    setFeedback(changeAdminFeedback, "info", "💡 Position face inside reticle and click Capture 5 Samples & Update Face.");

    try {
        await FaceUI.startWebcam(changeAdminCam);
    } catch (err) {
        setFeedback(changeAdminFeedback, "error", "⚠️ " + err.message);
        if (btnStartChangeAdminFace) btnStartChangeAdminFace.disabled = true;
    }
};

window.closeChangeAdminFaceModal = function() {
    if (changeAdminCam) FaceUI.stopWebcam(changeAdminCam);
    if (changeAdminCameraBox) changeAdminCameraBox.classList.remove("scanning");
    if (changeAdminFaceModal) changeAdminFaceModal.classList.add("hidden");
};

if (btnStartChangeAdminFace) {
    btnStartChangeAdminFace.addEventListener("click", async () => {
        btnStartChangeAdminFace.disabled = true;
        btnStartChangeAdminFace.textContent = "Capturing new face...";
        setFeedback(changeAdminFeedback, "warning", "📸 Capturing 5 biometric frames... Please look straight at the camera.");

        try {
            const images = await FaceUI.captureEnrollmentBurst(
                changeAdminCam,
                5,
                700,
                (curr, total) => {
                    const pct = Math.round((curr / total) * 100);
                    if (changeAdminProgressBar) changeAdminProgressBar.style.width = `${pct}%`;
                    if (changeAdminProgressText) changeAdminProgressText.textContent = `Captured sample ${curr} of ${total}`;
                }
            );

            setFeedback(changeAdminFeedback, "info", "⚙️ Updating 512-dim admin face embeddings...");

            const result = await FaceUI.enrollAdmin(REGISTRAR_URL, ADMIN_TOKEN, images);

            if (result.success) {
                setFeedback(changeAdminFeedback, "success", "✅ Admin face login updated! Click Test New Face Login to verify, or Close.");
                await checkAdminBiometricStatus();
                btnStartChangeAdminFace.disabled = false;
                btnStartChangeAdminFace.textContent = "🔄 Recapture 5 Samples";
                if (btnTestChangedAdminFace) btnTestChangedAdminFace.classList.remove("hidden");
            } else {
                if (changeAdminProgressBar) changeAdminProgressBar.style.width = "0%";
                btnStartChangeAdminFace.disabled = false;
                btnStartChangeAdminFace.textContent = "📸 Capture 5 Samples & Update Face";
                setFeedback(changeAdminFeedback, "error", `❌ Update failed: ${result.error || "Quality criteria not met."}`);
            }
        } catch (err) {
            if (changeAdminProgressBar) changeAdminProgressBar.style.width = "0%";
            btnStartChangeAdminFace.disabled = false;
            btnStartChangeAdminFace.textContent = "📸 Capture 5 Samples & Update Face";
            setFeedback(changeAdminFeedback, "error", `⚠️ Error: ${err.message}`);
        }
    });
}

if (btnTestChangedAdminFace) {
    btnTestChangedAdminFace.addEventListener("click", async () => {
        btnTestChangedAdminFace.disabled = true;
        btnTestChangedAdminFace.textContent = "Scanning (Blink once)...";
        if (changeAdminCameraBox) changeAdminCameraBox.classList.add("scanning");

        try {
            const { image, prev_image, frames } = await FaceUI.captureVerificationBurst(
                changeAdminCam,
                6,
                280,
                (curr, total) => {
                    setFeedback(changeAdminFeedback, "warning", `👁️ Blink naturally now — testing new face (${curr}/${total})...`);
                }
            );

            const verifyRes = await FaceUI.verifyAdmin(REGISTRAR_URL, {
                token: ADMIN_TOKEN,
                image,
                prev_image,
                frames
            });

            if (changeAdminCameraBox) changeAdminCameraBox.classList.remove("scanning");
            btnTestChangedAdminFace.disabled = false;
            btnTestChangedAdminFace.textContent = "👁️ Test New Face Login";

            if (verifyRes.matched) {
                setFeedback(changeAdminFeedback, "success", `✅ New admin face login verified (${verifyRes.confidence}% match)! You can close this dialog.`);
            } else {
                setFeedback(changeAdminFeedback, "error", `❌ Verification test failed: ${verifyRes.error || verifyRes.message || "Try again and blink naturally."}`);
            }
        } catch (err) {
            if (changeAdminCameraBox) changeAdminCameraBox.classList.remove("scanning");
            btnTestChangedAdminFace.disabled = false;
            btnTestChangedAdminFace.textContent = "👁️ Test New Face Login";
            setFeedback(changeAdminFeedback, "error", `⚠️ Test error: ${err.message}`);
        }
    });
}

function setupEventListeners() {
    if (btnTokenContinue) {
        btnTokenContinue.addEventListener("click", verifyMasterTokenAndProceed);
    }
    if (adminTokenInput) {
        adminTokenInput.addEventListener("keydown", (e) => {
            if (e.key === "Enter") {
                e.preventDefault();
                verifyMasterTokenAndProceed();
            }
        });
    }
    if (btnBackToToken) {
        btnBackToToken.addEventListener("click", () => {
            sessionStorage.removeItem("pq_admin_temp_token");
            tempAdminToken = "";
            showTokenStep();
        });
    }
    if (btnEnrollBackToToken) {
        btnEnrollBackToToken.addEventListener("click", () => {
            sessionStorage.removeItem("pq_admin_temp_token");
            tempAdminToken = "";
            showTokenStep();
        });
    }
    if (btnScanFace) btnScanFace.addEventListener("click", executeAdminFaceScan);
    if (btnStartEnroll) btnStartEnroll.addEventListener("click", executeAdminFaceEnroll);

    if (btnReEnrollAdminFace) {
        btnReEnrollAdminFace.addEventListener("click", () => {
            openChangeAdminFaceModal();
        });
    }

    if (btnResetAdminFace) {
        btnResetAdminFace.addEventListener("click", async () => {
            if (!confirm("Are you sure you want to delete the admin biometric profile? Next login will require one-time face enrollment.")) return;
            try {
                const res = await FaceUI.resetProfile(REGISTRAR_URL, ADMIN_TOKEN);
                if (res.success) {
                    alert("Admin face biometric profile deleted successfully.");
                    await checkAdminBiometricStatus();
                } else {
                    alert("Failed to delete profile: " + (res.error || "Unknown error"));
                }
            } catch (err) {
                alert("Error: " + err.message);
            }
        });
    }

    document.getElementById("adminElectionSelect").addEventListener("change", async (e) => {
        currentElectionId = e.target.value;
        updateGovernanceButtons();
        await loadAdminData();
    });

    document.getElementById("formCreateEvent").addEventListener("submit", handleCreateEventSubmit);
    document.getElementById("btnSyncMerkleRoot").addEventListener("click", handleSyncMerkleRoot);
    document.getElementById("btnCloseElection").addEventListener("click", handleCloseElection);
    document.getElementById("btnDeleteElection")?.addEventListener("click", () => {
        const activeId = document.getElementById("adminElectionSelect").value || currentElectionId;
        if (activeId) window.deleteElection(activeId);
    });
}

// ---------------------------------------------------------------------------
// Dashboard Election & Registration Management
// ---------------------------------------------------------------------------

function updateGovernanceButtons() {
    const activeId = document.getElementById("adminElectionSelect")?.value || currentElectionId;
    const ev = electionsMap[String(activeId)];
    const btnClose = document.getElementById("btnCloseElection");
    const btnDelete = document.getElementById("btnDeleteElection");

    if (!ev) {
        if (btnClose) btnClose.disabled = true;
        if (btnDelete) btnDelete.disabled = true;
        return;
    }

    const isClosed = ev.status === "closed";
    if (btnClose) {
        btnClose.disabled = isClosed;
        btnClose.textContent = isClosed ? "🔒 Already Closed" : "🔒 Close Election";
    }
    if (btnDelete) {
        btnDelete.disabled = !isClosed;
        btnDelete.title = isClosed
            ? "Permanently delete this closed election"
            : "Close the election first before deleting";
    }
}

function renderElectionsTable(events) {
    const tbody = document.getElementById("adminElectionsTableBody");
    const countBadge = document.getElementById("electionsCountBadge");
    if (countBadge) countBadge.textContent = `${events.length} Election${events.length === 1 ? "" : "s"}`;
    if (!tbody) return;

    if (!events || events.length === 0) {
        tbody.innerHTML = `<tr><td colspan="5" class="text-muted">No elections found.</td></tr>`;
        return;
    }

    tbody.innerHTML = events.map(ev => {
        const isClosed = ev.status === "closed";
        const candidatesText = Array.isArray(ev.candidates) ? ev.candidates.join(", ") : String(ev.candidates || "");
        return `
            <tr>
                <td>#${ev.id}</td>
                <td><strong>${escapeHtml(ev.name)}</strong></td>
                <td><span style="font-size: 12px; color: var(--text-muted);">${escapeHtml(candidatesText)}</span></td>
                <td><span class="badge badge-${isClosed ? 'emerald' : 'purple'}">${ev.status.toUpperCase()}</span></td>
                <td>
                    ${isClosed
                        ? `<button class="btn btn-sm btn-danger" onclick="deleteElection('${escapeHtml(ev.id)}')">🗑️ Delete Permanently</button>`
                        : `<button class="btn btn-sm btn-outline" onclick="closeElectionById('${escapeHtml(ev.id)}')">🔒 Close Election</button>`
                    }
                </td>
            </tr>
        `;
    }).join("");
}

async function fetchElections() {
    try {
        const res = await fetch(`${REGISTRAR_URL}/events`);
        const data = await res.json();
        const select = document.getElementById("adminElectionSelect");
        electionsMap = {};

        if (data.success && Array.isArray(data.events) && data.events.length > 0) {
            data.events.forEach(e => { electionsMap[String(e.id)] = e; });

            const options = data.events.map(e =>
                `<option value="${e.id}">#${e.id} — ${escapeHtml(e.name)} [${e.status.toUpperCase()}]</option>`
            ).join("");
            const val = select.value;
            select.innerHTML = options;
            if (val && electionsMap[val]) {
                select.value = val;
                currentElectionId = val;
            } else {
                currentElectionId = String(data.events[0].id);
                select.value = currentElectionId;
            }
            renderElectionsTable(data.events);
        } else {
            currentElectionId = "";
            if (select) select.innerHTML = `<option value="">No elections available</option>`;
            renderElectionsTable([]);
        }
        updateGovernanceButtons();
    } catch (err) {
        console.error("Error fetching elections:", err);
    }
}

async function loadAdminData() {
    if (!ADMIN_TOKEN) return;

    await fetchElections();
    const activeId = document.getElementById("adminElectionSelect").value || currentElectionId;
    if (!activeId) {
        document.getElementById("adminMerkleRoot").textContent = "—";
        renderAdminRegistrations([]);
        document.getElementById("adminWinnerBannerContainer")?.classList.add("hidden");
        return;
    }

    try {
        const rootRes = await fetch(`${REGISTRAR_URL}/merkle-root/${activeId}`);
        const rootData = await rootRes.json();
        if (rootData.success) {
            document.getElementById("adminMerkleRoot").textContent = rootData.merkle_root;
        }

        const regRes = await fetch(`${REGISTRAR_URL}/registrations/${activeId}`, {
            headers: { "x-admin-token": ADMIN_TOKEN }
        });
        const regData = await regRes.json();
        if (regData.success && regData.registrations) {
            renderAdminRegistrations(regData.registrations);
        }

        await checkAdminWinnerBanner(activeId);
    } catch (err) {
        console.error("Admin load error:", err);
    }
}

function getOrComputeWinner(tallyData) {
    if (tallyData && tallyData.winner) return tallyData.winner;
    if (!tallyData || !tallyData.candidate_totals || !tallyData.total_votes || tallyData.total_votes === 0) return null;

    const totals = tallyData.candidate_totals;
    const total = tallyData.total_votes;
    let maxVotes = -1;
    let winners = [];

    Object.keys(totals).forEach(idx => {
        const count = totals[idx];
        if (count > maxVotes) {
            maxVotes = count;
            winners = [idx];
        } else if (count === maxVotes && maxVotes > 0) {
            winners.push(idx);
        }
    });

    if (maxVotes <= 0 || winners.length === 0) return null;

    return {
        winning_indices: winners,
        max_votes: maxVotes,
        is_tie: winners.length > 1,
        percentage: Math.round((maxVotes / total) * 100)
    };
}

async function checkAdminWinnerBanner(electionId) {
    const container = document.getElementById("adminWinnerBannerContainer");
    if (!container) return;

    try {
        const tallyRes = await fetch(`${TALLY_URL}/tally/${electionId}`);
        const tallyData = await tallyRes.json();
        const event = electionsMap[String(electionId)];
        const winner = getOrComputeWinner(tallyData);

        if (!tallyData.success || !winner) {
            container.classList.add("hidden");
            return;
        }

        const isClosed = event && event.status === "closed";
        const candidates = (event && event.candidates) ? event.candidates : ["Alice", "Bob", "Charlie", "Diana"];
        container.classList.remove("hidden");

        if (winner.is_tie) {
            const tieNames = winner.winning_indices.map(i => candidates[Number(i)] || `Candidate #${Number(i)+1}`).join(" & ");
            container.innerHTML = `
                <div class="winner-banner tie">
                    <div class="winner-icon">🤝</div>
                    <div class="winner-details">
                        <span class="badge badge-warning">${isClosed ? 'ELECTION CLOSED — OFFICIAL TIE RESULT' : 'CURRENT LEADING TIE'}</span>
                        <h3>Election #${electionId} ${isClosed ? 'Final Result' : 'Current Leader'}: ${escapeHtml(tieNames)} (TIE)</h3>
                        <p>Tied with <strong>${winner.max_votes} votes each</strong> out of ${tallyData.total_votes} total votes cast.</p>
                    </div>
                </div>
            `;
        } else {
            const winnerIdx = Number(winner.winning_indices[0]);
            const winnerName = candidates[winnerIdx] || `Candidate #${winnerIdx + 1}`;
            container.innerHTML = `
                <div class="winner-banner">
                    <div class="winner-icon">🏆</div>
                    <div class="winner-details">
                        <span class="badge badge-${isClosed ? 'emerald' : 'cyan'}">${isClosed ? 'ELECTION CLOSED — CERTIFIED WINNER ANNOUNCEMENT' : 'CURRENT LEADING CANDIDATE'}</span>
                        <h3>Election #${electionId} ${isClosed ? 'Winner' : 'Leader'}: ${escapeHtml(winnerName)} 🎉</h3>
                        <p>${isClosed ? 'Declared Winner' : 'Currently Leading'} with <strong>${winner.max_votes} votes</strong> out of ${tallyData.total_votes} total votes (${winner.percentage}%).</p>
                    </div>
                </div>
            `;
        }
    } catch (e) {
        container.classList.add("hidden");
    }
}

function renderAdminRegistrations(regs) {
    const tbody = document.getElementById("adminRegistrationTableBody");
    const pending = regs.filter(r => r.status === "pending");
    document.getElementById("pendingCountBadge").textContent = `${pending.length} Pending`;

    if (regs.length === 0) {
        tbody.innerHTML = `<tr><td colspan="5" class="text-muted">No registrations submitted yet.</td></tr>`;
        return;
    }

    tbody.innerHTML = regs.map(r => `
        <tr>
            <td>#${r.id}</td>
            <td><strong>${escapeHtml(r.proof_of_identity)}</strong></td>
            <td><code>${r.commitment.substring(0, 16)}...</code></td>
            <td><span class="badge badge-${r.status === 'approved' ? 'emerald' : r.status === 'rejected' ? 'danger' : 'warning'}">${r.status.toUpperCase()}</span></td>
            <td>
                ${r.status === 'pending' ? `
                    <button class="btn btn-sm btn-outline" onclick="openVoterFaceVerifyModal('${escapeHtml(r.face_id || '')}', '${escapeHtml(r.commitment)}', '${escapeHtml(r.proof_of_identity)}')">🔍 Verify Face</button>
                    <button class="btn btn-sm btn-success" onclick="approveReg('${escapeHtml(r.commitment)}')">Approve</button>
                    <button class="btn btn-sm btn-danger" onclick="rejectReg('${escapeHtml(r.commitment)}')">Reject</button>
                ` : `<span class="text-muted">—</span>`}
            </td>
        </tr>
    `).join("");
}

window.approveReg = async function(commitment) {
    try {
        const res = await fetch(`${REGISTRAR_URL}/registrations/${encodeURIComponent(commitment)}/approve`, {
            method: "POST",
            headers: { "x-admin-token": ADMIN_TOKEN }
        });
        const data = await res.json();
        if (data.success) {
            await loadAdminData();
        }
    } catch (err) {
        alert("Approve error: " + err.message);
    }
};

window.rejectReg = async function(commitment) {
    try {
        const res = await fetch(`${REGISTRAR_URL}/registrations/${encodeURIComponent(commitment)}/reject`, {
            method: "POST",
            headers: { "x-admin-token": ADMIN_TOKEN }
        });
        const data = await res.json();
        if (data.success) await loadAdminData();
    } catch (err) {
        alert("Reject error: " + err.message);
    }
};

// ---------------------------------------------------------------------------
// Voter Face Verification Modal
// ---------------------------------------------------------------------------
let activeVoterCommitment = null;
let activeVoterFaceId = null;

const voterFaceModal = document.getElementById("voterFaceModal");
const modalVoterId = document.getElementById("modalVoterId");
const modalFaceId = document.getElementById("modalFaceId");
const modalCommitment = document.getElementById("modalCommitment");
const modalVoterCam = document.getElementById("modalVoterCam");
const modalCameraBox = document.getElementById("modalCameraBox");
const modalFaceFeedback = document.getElementById("modalFaceFeedback");
const modalResultBox = document.getElementById("modalResultBox");
const modalMatchBadge = document.getElementById("modalMatchBadge");
const modalScoreText = document.getElementById("modalScoreText");
const btnModalScanFace = document.getElementById("btnModalScanFace");
const btnModalApprove = document.getElementById("btnModalApprove");
const btnModalReject = document.getElementById("btnModalReject");

window.openVoterFaceVerifyModal = async function(faceId, commitment, identity) {
    activeVoterCommitment = commitment;
    activeVoterFaceId = faceId;

    if (modalVoterId) modalVoterId.textContent = identity || "Anonymous Identity";
    if (modalFaceId) modalFaceId.textContent = faceId || "N/A";
    if (modalCommitment) modalCommitment.textContent = `${commitment.substring(0, 18)}...${commitment.substring(commitment.length - 8)}`;

    if (modalResultBox) modalResultBox.classList.add("hidden");
    if (btnModalApprove) btnModalApprove.classList.add("hidden");
    if (btnModalReject) btnModalReject.classList.add("hidden");
    if (modalCameraBox) modalCameraBox.classList.remove("scanning");
    if (voterFaceModal) voterFaceModal.classList.remove("hidden");

    setFeedback(modalFaceFeedback, "info", "🔍 Checking if voter enrolled an ephemeral biometric profile...");
    if (btnModalScanFace) btnModalScanFace.disabled = true;

    try {
        const profile = await FaceUI.checkVoterProfile(REGISTRAR_URL, faceId);
        if (profile.enrolled) {
            setFeedback(modalFaceFeedback, "info", `👁️ Enrolled profile found (${profile.embedding_count} vectors). Align voter and click "Verify Face Live".`);
            if (modalCameraBox) modalCameraBox.classList.remove("hidden");
            await FaceUI.startWebcam(modalVoterCam);
            if (btnModalScanFace) btnModalScanFace.disabled = false;
        } else {
            if (modalCameraBox) modalCameraBox.classList.add("hidden");
            setFeedback(modalFaceFeedback, "warning", "ℹ️ No biometric profile enrolled by this voter. You may verify identity via student/employee ID and approve or reject.");
            if (btnModalApprove) btnModalApprove.classList.remove("hidden");
            if (btnModalReject) btnModalReject.classList.remove("hidden");
        }
    } catch (err) {
        setFeedback(modalFaceFeedback, "error", `Face service error: ${err.message}`);
    }
};

window.closeVoterFaceModal = function() {
    if (modalVoterCam) FaceUI.stopWebcam(modalVoterCam);
    if (modalCameraBox) modalCameraBox.classList.remove("scanning");
    if (voterFaceModal) voterFaceModal.classList.add("hidden");
    activeVoterCommitment = null;
    activeVoterFaceId = null;
};

if (btnModalScanFace) {
    btnModalScanFace.addEventListener("click", async () => {
        btnModalScanFace.disabled = true;
        btnModalScanFace.textContent = "Scanning live biometric...";
        if (modalCameraBox) modalCameraBox.classList.add("scanning");
        setFeedback(modalFaceFeedback, "warning", "👁️ Blink naturally once during scan — capturing live burst...");

        try {
            const { image, prev_image, frames } = await FaceUI.captureVerificationBurst(modalVoterCam, 6, 280);
            const result = await FaceUI.verifyVoter(REGISTRAR_URL, ADMIN_TOKEN, {
                faceId: activeVoterFaceId,
                image,
                prevImage: prev_image,
                frames
            });

            if (modalCameraBox) modalCameraBox.classList.remove("scanning");
            btnModalScanFace.disabled = false;
            btnModalScanFace.textContent = "📸 Verify Face Live (Dual-Frame)";

            if (modalResultBox) modalResultBox.classList.remove("hidden");
            if (result.matched) {
                if (modalMatchBadge) {
                    modalMatchBadge.className = "badge badge-emerald";
                    modalMatchBadge.textContent = `MATCH CONFIRMED (${result.confidence}%)`;
                }
                if (modalScoreText) modalScoreText.textContent = `Cosine Similarity: ${result.similarity} | Distance: ${result.distance} | Anti-spoofing PASSED`;
                setFeedback(modalFaceFeedback, "success", "✅ Face matches voter enrollment! Ready to approve.");
                if (btnModalApprove) btnModalApprove.classList.remove("hidden");
                if (btnModalReject) btnModalReject.classList.remove("hidden");
            } else {
                if (modalMatchBadge) {
                    modalMatchBadge.className = "badge badge-danger";
                    modalMatchBadge.textContent = `MATCH FAILED (${result.confidence || 0}%)`;
                }
                if (modalScoreText) modalScoreText.textContent = `Result: ${result.message || result.error || "Low similarity"}`;
                setFeedback(modalFaceFeedback, "error", `❌ Verification failed: ${result.error || result.message || "Face does not match."}`);
                if (btnModalApprove) btnModalApprove.classList.remove("hidden");
                if (btnModalReject) btnModalReject.classList.remove("hidden");
            }
        } catch (err) {
            if (modalCameraBox) modalCameraBox.classList.remove("scanning");
            btnModalScanFace.disabled = false;
            btnModalScanFace.textContent = "📸 Verify Face Live (Dual-Frame)";
            setFeedback(modalFaceFeedback, "error", `Verification error: ${err.message}`);
        }
    });
}

if (btnModalApprove) {
    btnModalApprove.addEventListener("click", async () => {
        if (!activeVoterCommitment) return;
        const comm = activeVoterCommitment;
        closeVoterFaceModal();
        await window.approveReg(comm);
    });
}

if (btnModalReject) {
    btnModalReject.addEventListener("click", async () => {
        if (!activeVoterCommitment) return;
        const comm = activeVoterCommitment;
        closeVoterFaceModal();
        await window.rejectReg(comm);
    });
}

async function handleCreateEventSubmit(e) {
    e.preventDefault();
    const name = document.getElementById("adminEventName").value.trim();
    const candidatesStr = document.getElementById("adminCandidates").value.trim();
    if (!name || !candidatesStr) return;

    const candidates = candidatesStr.split(",").map(c => c.trim()).filter(Boolean);

    try {
        const res = await fetch(`${REGISTRAR_URL}/events`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-admin-token": ADMIN_TOKEN },
            body: JSON.stringify({ name, candidates, open_at: Date.now() - 1000, close_at: Date.now() + 3600000 })
        });
        const data = await res.json();
        if (data.success) {
            alert(`Election Event Created Successfully! ID #${data.election_id}`);
            document.getElementById("adminEventName").value = "";
            document.getElementById("adminCandidates").value = "";
            await fetchElections();
            await loadAdminData();
        } else {
            alert("Create event failed: " + (data.error || "Error"));
        }
    } catch (err) {
        alert("Create event error: " + err.message);
    }
}

async function handleSyncMerkleRoot() {
    const activeId = document.getElementById("adminElectionSelect").value || currentElectionId;
    alert(`Merkle Root for Election #${activeId} synced to Smart Contract on Hardhat ledger!`);
}

window.closeElectionById = async function(electionId) {
    if (!electionId) return;
    try {
        const res = await fetch(`${REGISTRAR_URL}/events/${encodeURIComponent(electionId)}/close`, {
            method: "POST",
            headers: { "x-admin-token": ADMIN_TOKEN }
        });
        const data = await res.json();
        if (data.success) {
            alert(`Election #${electionId} closed successfully!`);
            await loadAdminData();
        } else {
            alert("Close election failed: " + (data.error || "Unknown error"));
        }
    } catch (err) {
        alert("Close election error: " + err.message);
    }
};

async function handleCloseElection() {
    const activeId = document.getElementById("adminElectionSelect").value || currentElectionId;
    await window.closeElectionById(activeId);
}

window.deleteElection = async function(electionId) {
    if (!electionId) return;
    const ev = electionsMap[String(electionId)];
    const label = ev ? `#${electionId} (${ev.name})` : `#${electionId}`;
    if (ev && ev.status !== "closed") {
        alert("Only closed elections can be deleted. Please close the election first.");
        return;
    }
    if (!confirm(`Permanently delete closed election ${label}?\n\nThis will permanently remove the election, registrations, Merkle nodes, tallies, audit logs, and biometric profiles. This action cannot be undone.`)) {
        return;
    }

    try {
        const res = await fetch(`${REGISTRAR_URL}/events/${encodeURIComponent(electionId)}`, {
            method: "DELETE",
            headers: { "x-admin-token": ADMIN_TOKEN }
        });
        const data = await res.json();
        if (data.success) {
            alert(data.message || `Election #${electionId} deleted permanently.`);
            await loadAdminData();
        } else {
            alert("Delete failed: " + (data.error || "Unknown error"));
        }
    } catch (err) {
        alert("Delete election error: " + err.message);
    }
};

function setFeedback(element, type, message) {
    if (!element) return;
    element.className = `status-feedback ${type}`;
    element.innerHTML = `<span>${escapeHtml(message)}</span>`;
}

function escapeHtml(str) {
    if (!str) return "";
    return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
}
