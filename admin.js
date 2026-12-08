/* ==========================================================================
   ADMIN PAGE — จัดการข้อมูลแผนก/ตำแหน่ง และดูใบสมัคร
   ใช้ Firebase project เดียวกับหน้าเว็บสาธารณะ (firebase-config.js)
   ต้องล็อกอินด้วย Firebase Authentication (Email/Password) ก่อนใช้งาน
   ========================================================================== */
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.13.0/firebase-app.js";
import {
  getFirestore, collection, doc, setDoc, addDoc, updateDoc, deleteDoc,
  getDocs, getDoc, query, orderBy, deleteField, writeBatch, serverTimestamp,
  onSnapshot, limit, FieldPath
} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js";
import {
  getAuth, signInWithEmailAndPassword, signOut, onAuthStateChanged,
  GoogleAuthProvider, signInWithPopup
} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";
import {
  getStorage, ref, deleteObject, uploadBytes, getDownloadURL
} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-storage.js";
import {
  firebaseConfig, HR_NOTIFY_EMAILS, APPLICATIONS_COLLECTION,
  DEPARTMENTS_COLLECTION, BRANCHES_COLLECTION, SETTINGS_COLLECTION
} from "./firebase-config.js";
import { DEFAULT_DEPARTMENTS } from "./departments-data.js";
import { DEFAULT_BRANCHES } from "./branches-data.js";
import { DEFAULT_FORM_FIELDS, FIELD_TYPES } from "./form-defaults.js";
import {
  initAudit, logAction, markLoginIntent, consumeLoginIntent,
  AUDIT_COLLECTION, AUDIT_ACTIONS, AUDIT_GROUPS
} from "./audit-log.js";

function genId(prefix){
  return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

const firebaseApp = initializeApp(firebaseConfig);
const db = getFirestore(firebaseApp);
const auth = getAuth(firebaseApp);
const storage = getStorage(firebaseApp);
const FIREBASE_NOT_CONFIGURED = firebaseConfig.apiKey === "YOUR_API_KEY";
initAudit(db, auth, "admin");

document.getElementById("year").textContent = new Date().getFullYear();

const $ = id => document.getElementById(id);
function escapeHtml(str){
  return String(str ?? "").replace(/[&<>"']/g, s => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[s]));
}
function setStatus(el, msg, kind = ""){
  el.textContent = msg;
  el.className = "form-status" + (kind ? " " + kind : "");
}

/* ==========================================================================
   AUTH — ล็อกอิน / ล็อกเอาต์ / สลับหน้าจอ
   ========================================================================== */
const loginView = $("login-view");
const adminView = $("admin-view");
const deniedView = $("denied-view");
const logoutBtn = $("logout-btn");
const STAFF_COLLECTION = "staff";
let myRole = null;

/* ບົດບາດຂອງບັນຊີທີ່ລ໋ອກອິນ — ບໍ່ມີ staff doc = ບໍ່ມີສິດ (null) */
async function fetchMyRole(uid){
  try {
    const snap = await getDoc(doc(db, STAFF_COLLECTION, uid));
    if(snap.exists() && snap.data().role) return snap.data().role;
  } catch (err){ console.warn("ອ່ານບົດບາດບໍ່ໄດ້:", err); }
  return null;
}

/* ບັນຊີທີ່ບໍ່ໄດ້ລົງທະບຽນໃນ staff — ອອກຈາກລະບົບ
   ຖ້າເປັນບັນຊີ Google ທີ່ຫາກໍ່ຖືກສ້າງຂຶ້ນຕອນກົດລ໋ອກອິນ ໃຫ້ລຶບທິ້ງເລີຍ ບໍ່ໃຫ້ຄ້າງໃນ Firebase Auth */
async function rejectUnregistered(user){
  const email = user.email || "";
  const isNewGoogle = user.providerData.length === 1
    && user.providerData[0].providerId === "google.com"
    && user.metadata.creationTime === user.metadata.lastSignInTime;
  try {
    if(isNewGoogle) await user.delete();
    else await signOut(auth);
  } catch (err){
    console.warn(err);
    await signOut(auth).catch(() => {});
  }
  setStatus($("login-status"),
    `ບັນຊີ ${email} ຍັງບໍ່ໄດ້ຮັບສິດເຂົ້າລະບົບ — ກະລຸນາຕິດຕໍ່ພະແນກໄອທີ`, "err");
}

if(FIREBASE_NOT_CONFIGURED){
  loginView.hidden = false;
  setStatus($("login-status"), "ຍັງບໍ່ໄດ້ຕັ້ງຄ່າ Firebase — ແກ້ໄຂ firebase-config.js ກ່ອນ (ເບິ່ງ README.md)", "err");
}

onAuthStateChanged(auth, async user => {
  if(FIREBASE_NOT_CONFIGURED) return;
  if(user){
    myRole = await fetchMyRole(user.uid);
    if(!myRole){
      await rejectUnregistered(user);
      return;
    }
    const loginMethod = consumeLoginIntent();
    if(loginMethod){
      logAction("login", `ເຂົ້າສູ່ລະບົບໜ້າ admin (${loginMethod === "google" ? "Google" : "ອີເມວ/ລະຫັດຜ່ານ"})`,
        { details: { method: loginMethod, role: myRole } });
    }
    if(myRole !== "admin"){
      /* ບັນຊີຜູ້ສຳພາດ — ບໍ່ໃຫ້ເຂົ້າແຜງຄວບຄຸມ (rules ກໍ່ບລັອກໄວ້ອີກຊັ້ນ) */
      loginView.hidden = true;
      adminView.hidden = true;
      deniedView.hidden = false;
      logoutBtn.hidden = false;
      $("denied-email").textContent = user.email || "(ບໍ່ຮູ້ອີເມວ)";
      return;
    }
    loginView.hidden = true;
    deniedView.hidden = true;
    adminView.hidden = false;
    logoutBtn.hidden = false;
    $("admin-email").textContent = user.email || "(ບໍ່ຮູ້ອີເມວ)";
    loadDepartments().then(loadBranches);
    loadApplications();
    loadSettings();
    loadQueueSettings();
    loadStaff();
  } else {
    stopAuditLogs();
    loginView.hidden = false;
    adminView.hidden = true;
    deniedView.hidden = true;
    logoutBtn.hidden = true;
  }
});

$("login-form").addEventListener("submit", async e => {
  e.preventDefault();
  if(FIREBASE_NOT_CONFIGURED) return;
  const email = $("login-email").value.trim();
  const password = $("login-password").value;
  if(!email || !password){
    setStatus($("login-status"), "ກະລຸນາປ້ອນອີເມວ ແລະ ລະຫັດຜ່ານ", "err");
    return;
  }
  $("login-submit").disabled = true;
  setStatus($("login-status"), "ກຳລັງເຂົ້າສູ່ລະບົບ...");
  try {
    markLoginIntent("password");
    await signInWithEmailAndPassword(auth, email, password);
    setStatus($("login-status"), "");
  } catch (err){
    console.error(err);
    const msg = {
      "auth/invalid-credential": "ອີເມວ ຫຼື ລະຫັດຜ່ານບໍ່ຖືກຕ້ອງ",
      "auth/user-not-found": "ບໍ່ພົບບັນຊີນີ້ໃນລະບົບ",
      "auth/wrong-password": "ລະຫັດຜ່ານບໍ່ຖືກຕ້ອງ",
      "auth/too-many-requests": "ລອງຜິດຫຼາຍຄັ້ງເກີນໄປ ກະລຸນາລໍຖ້າສັກຄູ່ແລ້ວລອງໃໝ່",
      "auth/operation-not-allowed": "ຍັງບໍ່ໄດ້ເປີດໃຊ້ Email/Password ໃນ Firebase Console → Authentication"
    }[err.code] || "ເຂົ້າສູ່ລະບົບບໍ່ສຳເລັດ: " + err.code;
    setStatus($("login-status"), msg, "err");
  } finally {
    $("login-submit").disabled = false;
  }
});

/* ລ໋ອກອິນດ້ວຍ Google — ກວດສິດຕໍ່ໃນ onAuthStateChanged */
$("google-login-btn").addEventListener("click", async () => {
  if(FIREBASE_NOT_CONFIGURED) return;
  const btn = $("google-login-btn");
  btn.disabled = true;
  setStatus($("login-status"), "ກຳລັງເຂົ້າສູ່ລະບົບດ້ວຍ Google...");
  try {
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: "select_account" });
    markLoginIntent("google");
    await signInWithPopup(auth, provider);
  } catch (err){
    console.error(err);
    if(err.code === "auth/popup-closed-by-user" || err.code === "auth/cancelled-popup-request"){
      setStatus($("login-status"), "");
      return;
    }
    const msg = {
      "auth/popup-blocked": "Browser ບລັອກໜ້າຕ່າງ popup — ກະລຸນາອະນຸຍາດ popup ແລ້ວລອງໃໝ່",
      "auth/account-exists-with-different-credential": "ອີເມວນີ້ມີບັນຊີແບບລະຫັດຜ່ານຢູ່ແລ້ວ — ກະລຸນາເຂົ້າດ້ວຍອີເມວ ແລະ ລະຫັດຜ່ານ",
      "auth/unauthorized-domain": "ໂດເມນນີ້ຍັງບໍ່ໄດ້ຮັບອະນຸຍາດໃນ Firebase → Authentication → Settings → Authorized domains",
      "auth/operation-not-allowed": "ຍັງບໍ່ໄດ້ເປີດໃຊ້ Google ໃນ Firebase Console → Authentication"
    }[err.code] || "ເຂົ້າສູ່ລະບົບບໍ່ສຳເລັດ: " + err.code;
    setStatus($("login-status"), msg, "err");
  } finally {
    btn.disabled = false;
  }
});

async function logoutWithLog(){
  await logAction("logout", "ອອກຈາກລະບົບໜ້າ admin");
  await signOut(auth);
}
logoutBtn.addEventListener("click", logoutWithLog);

/* ==========================================================================
   TABS
   ========================================================================== */
document.querySelectorAll(".tab-btn").forEach(btn => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab-btn").forEach(b => b.classList.toggle("is-active", b === btn));
    $("tab-departments").hidden = btn.dataset.tab !== "departments";
    $("tab-branches").hidden = btn.dataset.tab !== "branches";
    $("tab-applications").hidden = btn.dataset.tab !== "applications";
    $("tab-settings").hidden = btn.dataset.tab !== "settings";
    $("tab-queue").hidden = btn.dataset.tab !== "queue";
    $("tab-logs").hidden = btn.dataset.tab !== "logs";
    if(btn.dataset.tab === "queue") renderQueueBoard();
    if(btn.dataset.tab === "logs") startAuditLogs();
  });
});

/* ---------- ແທັບຍ່ອຍໃນ "ຕັ້ງຄ່າ" (ຈື່ແທັບຍ່ອຍລ່າສຸດໄວ້ໃນ browser ນີ້) ---------- */
function showSettingsSubtab(name){
  const btns = [...document.querySelectorAll("[data-subtab]")];
  if(!btns.some(b => b.dataset.subtab === name)) name = btns[0]?.dataset.subtab;
  btns.forEach(b => {
    const on = b.dataset.subtab === name;
    b.classList.toggle("is-active", on);
    b.setAttribute("aria-selected", on ? "true" : "false");
  });
  document.querySelectorAll("[data-subpanel]").forEach(p => { p.hidden = p.dataset.subpanel !== name; });
  try { localStorage.setItem("ssmi-admin-settings-subtab", name); } catch (err){}
}
document.querySelectorAll("[data-subtab]").forEach(btn =>
  btn.addEventListener("click", () => showSettingsSubtab(btn.dataset.subtab)));
try { showSettingsSubtab(localStorage.getItem("ssmi-admin-settings-subtab") || "users"); }
catch (err){ showSettingsSubtab("users"); }

/* ==========================================================================
   DEPARTMENTS — โหลด / เพิ่ม / แก้ไข / ลบ / จัดลำดับ
   ========================================================================== */
let departments = [];

async function loadDepartments(){
  const listEl = $("dept-admin-list");
  listEl.innerHTML = `<p class="admin-loading">ກຳລັງໂຫຼດຂໍ້ມູນພະແນກ...</p>`;
  try {
    const snap = await getDocs(query(collection(db, DEPARTMENTS_COLLECTION), orderBy("order")));
    departments = snap.docs.map(d => ({ docId: d.id, ...d.data() }));
    await backfillPositionIds();
    renderDepartmentList();
  } catch (err){
    console.error(err);
    listEl.innerHTML = `<p class="admin-error">ໂຫຼດຂໍ້ມູນບໍ່ສຳເລັດ: ${escapeHtml(err.message)}</p>`;
  }
}

/* ตำแหน่งเก่าที่บันทึกไว้ก่อนมีระบบสาขาจะยังไม่มี id — เติมให้ครั้งเดียว
   แล้วบันทึกกลับ Firestore เพื่อให้ id คงที่ ใช้อ้างอิงจากสาขาได้ */
async function backfillPositionIds(){
  const updates = [];
  for(const d of departments){
    let changed = false;
    const positions = (d.positions || []).map(p => {
      if(p.id) return p;
      changed = true;
      return { ...p, id: genId("pos") };
    });
    if(changed){
      d.positions = positions;
      updates.push(updateDoc(doc(db, DEPARTMENTS_COLLECTION, d.docId), { positions }));
    }
  }
  if(updates.length){
    try { await Promise.all(updates); }
    catch (err){ console.error("เติม id ตำแหน่งเก่าไม่สำเร็จ:", err); }
  }
}

function renderDepartmentList(){
  const listEl = $("dept-admin-list");
  if(!departments.length){
    listEl.innerHTML = `
      <div class="admin-empty">
        <p>ຍັງບໍ່ມີຂໍ້ມູນພະແນກໃນ Firestore</p>
        <p class="admin-empty-sub">ໜ້າເວັບສາທາລະນະຈະສະແດງຂໍ້ມູນຕັ້ງຕົ້ນ (${DEFAULT_DEPARTMENTS.length} ພະແນກ) ໄປພາງກ່ອນ ຈົນກວ່າຈະມີຂໍ້ມູນແທ້ໃນລະບົບ — ກົດ "+ ເພີ່ມພະແນກການໃໝ່" ດ້ານເທິງເພື່ອເລີ່ມ</p>
      </div>`;
    return;
  }
  listEl.innerHTML = departments.map((d, idx) => `
    <div class="dept-admin-card" data-docid="${escapeHtml(d.docId)}">
      <div class="dept-admin-main">
        <span class="dept-code">${escapeHtml(d.code || "—")}</span>
        <div class="dept-admin-info">
          <h3>${escapeHtml(d.name || "(ບໍ່ມີຊື່)")}</h3>
          <p>${escapeHtml(d.mission || "")}</p>
          <div class="dept-admin-meta">
            <span>ລຳດັບ: ${d.order ?? "-"}</span>
            <span>${(d.responsibilities || []).length} ພາລະກິດ</span>
            <span>${(d.positions || []).length} ຕຳແໜ່ງໃນຄັງ (ໃຊ້ງານ ${(d.positions || []).filter(p => p.active !== false).length})</span>
            <span>🖼️ ໃສ່ຮູບເອງແລ້ວ ${(d.positions || []).filter(p => p.image).length} ຕຳແໜ່ງ</span>
          </div>
        </div>
      </div>
      <div class="dept-admin-actions">
        <button class="btn btn--ghost btn--sm" data-move="up" ${idx === 0 ? "disabled" : ""} title="ເລື່ອນຂຶ້ນ">↑</button>
        <button class="btn btn--ghost btn--sm" data-move="down" ${idx === departments.length - 1 ? "disabled" : ""} title="ເລື່ອນລົງ">↓</button>
        <button class="btn btn--ghost btn--sm" data-action="edit">ແກ້ໄຂ</button>
        <button class="btn btn--danger btn--sm" data-action="delete">ລຶບ</button>
      </div>
    </div>
  `).join("");

  listEl.querySelectorAll(".dept-admin-card").forEach(card => {
    const docId = card.dataset.docid;
    card.querySelector('[data-action="edit"]').addEventListener("click", () => openDeptModal(docId));
    card.querySelector('[data-action="delete"]').addEventListener("click", () => deleteDepartment(docId));
    card.querySelector('[data-move="up"]').addEventListener("click", () => moveDepartment(docId, -1));
    card.querySelector('[data-move="down"]').addEventListener("click", () => moveDepartment(docId, +1));
  });
}

async function moveDepartment(docId, dir){
  const idx = departments.findIndex(d => d.docId === docId);
  const swapIdx = idx + dir;
  if(idx < 0 || swapIdx < 0 || swapIdx >= departments.length) return;
  const a = departments[idx], b = departments[swapIdx];
  const orderA = a.order ?? idx + 1, orderB = b.order ?? swapIdx + 1;
  try {
    await Promise.all([
      updateDoc(doc(db, DEPARTMENTS_COLLECTION, a.docId), { order: orderB }),
      updateDoc(doc(db, DEPARTMENTS_COLLECTION, b.docId), { order: orderA })
    ]);
    logAction("dept_reorder", `ສະຫຼັບລຳດັບພະແນກ "${a.name}" ກັບ "${b.name}"`,
      { targetType: "department", targetId: a.docId, targetLabel: a.name });
    await loadDepartments();
  } catch (err){
    console.error(err);
    setStatus($("dept-status"), "ສະຫຼັບລຳດັບບໍ່ສຳເລັດ: " + err.message, "err");
  }
}

async function deleteDepartment(docId){
  const d = departments.find(x => x.docId === docId);
  if(!d) return;
  const ok = confirm(`ຢືນຢັນລຶບພະແນກ "${d.name}" ?\n\nຕຳແໜ່ງທັງໝົດ ${(d.positions || []).length} ຕຳແໜ່ງໃນພະແນກນີ້ຈະຖືກລຶບໄປນຳ ແລະ ໜ້າເວັບສາທາລະນະຈະບໍ່ສະແດງພະແນກນີ້ອີກ\n(ໃບສະໝັກເກົ່າທີ່ເຄີຍສົ່ງເຂົ້າມາຈະບໍ່ຖືກລຶບ)`);
  if(!ok) return;
  try {
    await deleteDoc(doc(db, DEPARTMENTS_COLLECTION, docId));
    logAction("dept_delete", `ລຶບພະແນກ "${d.name}" (${(d.positions || []).length} ຕຳແໜ່ງ)`,
      { targetType: "department", targetId: docId, targetLabel: d.name });
    setStatus($("dept-status"), `ລຶບພະແນກ "${d.name}" ຮຽບຮ້ອຍ`, "ok");
    await loadDepartments();
  } catch (err){
    console.error(err);
    setStatus($("dept-status"), "ລຶບບໍ່ສຳເລັດ: " + err.message, "err");
  }
}

/* ---------- นำเข้าข้อมูลตั้งต้น ---------- */


/* ==========================================================================
   DEPARTMENT MODAL — ฟอร์มเพิ่ม/แก้ไขแผนก + ตัวแก้ไขตำแหน่ง
   ========================================================================== */
const deptOverlay = $("dept-overlay");
const positionsContainer = $("positions-container");

function positionBlockHtml(p = {}){
  const duties = (p.duties || []).join("\n");
  return `
    <div class="position-edit-block" data-pos-id="${escapeHtml(p.id || genId("pos"))}">
      <div class="position-edit-head">
        <span class="position-edit-label">ຕຳແໜ່ງ</span>
        <div class="field-block-actions">
          <label class="check-inline">
            <input type="checkbox" class="pos-active" ${p.active === false ? "" : "checked"}>
            <span>ໃຊ້ງານຢູ່ (ຕິກອອກ = ເຊື່ອງທຸກສາຂາ)</span>
          </label>
          <button type="button" class="btn btn--danger btn--sm" data-remove-position>ລຶບຕຳແໜ່ງນີ້</button>
        </div>
      </div>
      <div class="field-grid">
        <label class="field">
          <span>ຊື່ຕຳແໜ່ງ <em>*</em></span>
          <input type="text" class="pos-title" value="${escapeHtml(p.title || "")}" placeholder="ພະນັກງານ...">
        </label>
        <label class="field">
          <span>ປະເພດ</span>
          <input type="text" class="pos-type" value="${escapeHtml(p.type || "ເຕັມເວລາ")}" placeholder="ເຕັມເວລາ / ສັນຍາຈ້າງ">
        </label>
      </div>
      <label class="field">
        <span>ຄຳອະທິບາຍຕຳແໜ່ງ</span>
        <textarea class="pos-description" rows="2">${escapeHtml(p.description || "")}</textarea>
      </label>

      <!-- ຮູບປະກອບຕຳແໜ່ງ — ຈະສະແດງເທິງບັດຕຳແໜ່ງໃນໜ້າເວັບສາທາລະນະ -->
      <div class="field">
        <span>ຮູບປະກອບຕຳແໜ່ງ</span>
        <div class="pos-image-row">
          <div class="pos-image-preview" data-pos-preview>
            ${p.image
              ? `<img src="${escapeHtml(p.image)}" alt="">`
              : `<span class="pos-image-empty">ຍັງບໍ່ມີຮູບ<br>(ລະບົບຈະເລືອກໃຫ້ອັດຕະໂນມັດ)</span>`}
          </div>
          <div class="pos-image-controls">
            <input type="url" class="pos-image" value="${escapeHtml(p.image || "")}"
                   placeholder="ວາງລິ້ງຮູບ https://... ຫຼື ກົດອັບໂຫຼດຮູບ">
            <div class="field-block-actions">
              <label class="btn btn--ghost btn--sm pos-upload-label">
                ອັບໂຫຼດຮູບ
                <input type="file" class="pos-image-file" accept="image/*" hidden>
              </label>
              <button type="button" class="btn btn--ghost btn--sm" data-pos-image-clear>ລຶບຮູບ</button>
              <span class="form-status pos-image-status"></span>
            </div>
          </div>
        </div>
      </div>
      <label class="field">
        <span>ພາລະໜ້າທີ່ໂດຍລະອຽດ (1 ແຖວ = 1 ຂໍ້)</span>
        <textarea class="pos-duties" rows="5">${escapeHtml(duties)}</textarea>
      </label>
    </div>
  `;
}

function addPositionBlock(p){
  positionsContainer.insertAdjacentHTML("beforeend", positionBlockHtml(p));
  const block = positionsContainer.lastElementChild;
  block.querySelector("[data-remove-position]").addEventListener("click", () => {
    if(confirm("ລຶບຕຳແໜ່ງນີ້ອອກຈາກຟອມ? (ຈະມີຜົນເມື່ອກົດບັນທຶກພະແນກ)")) block.remove();
  });
  bindPositionImage(block);
}

/* ==========================================================================
   ຮູບປະກອບຕຳແໜ່ງ
   ເກັບເປັນລິ້ງ (URL) ໄວ້ໃນ position.image
   ໃສ່ໄດ້ 2 ວິທີ: ວາງລິ້ງເອງ ຫຼື ອັບໂຫຼດຮູບຂຶ້ນ Firebase Storage
   ຖ້າປະຫວ່າງໄວ້ ໜ້າເວັບຈະເລືອກຮູບໃຫ້ອັດຕະໂນມັດຕາມຊື່ຕຳແໜ່ງ
   ========================================================================== */
const MAX_POSITION_IMAGE = 3 * 1024 * 1024;   // 3 MB

function setPositionPreview(block, url){
  const box = block.querySelector("[data-pos-preview]");
  box.innerHTML = url
    ? `<img src="${escapeHtml(url)}" alt="">`
    : `<span class="pos-image-empty">ຍັງບໍ່ມີຮູບ<br>(ລະບົບຈະເລືອກໃຫ້ອັດຕະໂນມັດ)</span>`;
}

function bindPositionImage(block){
  const urlInput = block.querySelector(".pos-image");
  const fileInput = block.querySelector(".pos-image-file");
  const statusEl = block.querySelector(".pos-image-status");

  urlInput.addEventListener("input", () => setPositionPreview(block, urlInput.value.trim()));

  block.querySelector("[data-pos-image-clear]").addEventListener("click", () => {
    urlInput.value = "";
    setPositionPreview(block, "");
    setStatus(statusEl, "ລຶບຮູບແລ້ວ — ກົດ \"ບັນທຶກພະແນກ\" ເພື່ອຢືນຢັນ", "ok");
  });

  fileInput.addEventListener("change", async () => {
    const file = fileInput.files[0];
    if(!file) return;
    if(!file.type.startsWith("image/")){
      setStatus(statusEl, "ກະລຸນາເລືອກໄຟລ໌ຮູບເທົ່ານັ້ນ", "err");
      fileInput.value = "";
      return;
    }
    if(file.size > MAX_POSITION_IMAGE){
      setStatus(statusEl, "ຮູບໃຫຍ່ເກີນ 3 MB ກະລຸນາຫຍໍ້ຮູບກ່ອນ", "err");
      fileInput.value = "";
      return;
    }
    setStatus(statusEl, "ກຳລັງອັບໂຫຼດຮູບ...");
    try {
      const posId = block.dataset.posId || genId("pos");
      const safeName = file.name.replace(/[^\w.\-]/g, "_");
      const path = `position-images/${posId}-${Date.now()}-${safeName}`;
      const snap = await uploadBytes(ref(storage, path), file);
      const url = await getDownloadURL(snap.ref);
      urlInput.value = url;
      setPositionPreview(block, url);
      setStatus(statusEl, "ອັບໂຫຼດສຳເລັດ — ຢ່າລືມກົດ \"ບັນທຶກພະແນກ\"", "ok");
    } catch (err){
      console.error(err);
      setStatus(statusEl, "ອັບໂຫຼດບໍ່ສຳເລັດ: " + err.message, "err");
    } finally {
      fileInput.value = "";
    }
  });
}

$("add-position-btn").addEventListener("click", () => addPositionBlock({}));

function openDeptModal(docId = null){
  const d = docId ? departments.find(x => x.docId === docId) : null;
  $("dept-modal-title").textContent = d ? `ແກ້ໄຂພະແນກ: ${d.name}` : "ເພີ່ມພະແນກໃໝ່";
  $("dept-doc-id").value = d ? d.docId : "";
  $("dept-code").value = d?.code || "";
  $("dept-name").value = d?.name || "";
  $("dept-mission").value = d?.mission || "";
  $("dept-order").value = d?.order ?? (departments.length + 1);
  $("dept-responsibilities").value = (d?.responsibilities || []).join("\n");
  positionsContainer.innerHTML = "";
  (d?.positions || []).forEach(p => addPositionBlock(p));
  setStatus($("dept-form-status"), "");
  deptOverlay.hidden = false;
  document.body.style.overflow = "hidden";
  $("dept-code").focus();
}

function closeDeptModal(){
  deptOverlay.hidden = true;
  document.body.style.overflow = "";
}

$("add-dept-btn").addEventListener("click", () => openDeptModal(null));
$("dept-close").addEventListener("click", closeDeptModal);
deptOverlay.addEventListener("click", e => { if(e.target === deptOverlay) closeDeptModal(); });
document.addEventListener("keydown", e => { if(e.key === "Escape" && !deptOverlay.hidden) closeDeptModal(); });

function linesToArray(text){
  return text.split("\n").map(s => s.trim()).filter(Boolean);
}

$("dept-form").addEventListener("submit", async e => {
  e.preventDefault();
  const docId = $("dept-doc-id").value;
  const code = $("dept-code").value.trim();
  const name = $("dept-name").value.trim();
  if(!code || !name){
    setStatus($("dept-form-status"), "ກະລຸນາປ້ອນລະຫັດພະແນກ ແລະ ຊື່ພະແນກ", "err");
    return;
  }

  const positions = [...positionsContainer.querySelectorAll(".position-edit-block")].map(block => ({
    id: block.dataset.posId || genId("pos"),
    title: block.querySelector(".pos-title").value.trim(),
    active: block.querySelector(".pos-active").checked,
    type: block.querySelector(".pos-type").value.trim() || "ເຕັມເວລາ",
    description: block.querySelector(".pos-description").value.trim(),
    image: block.querySelector(".pos-image").value.trim(),
    duties: linesToArray(block.querySelector(".pos-duties").value)
  })).filter(p => p.title);

  const data = {
    code: code.toUpperCase(),
    name,
    mission: $("dept-mission").value.trim(),
    order: Number($("dept-order").value) || departments.length + 1,
    responsibilities: linesToArray($("dept-responsibilities").value),
    positions
  };

  $("dept-save").disabled = true;
  setStatus($("dept-form-status"), "ກຳລັງບັນທຶກ...");
  try {
    if(docId){
      await setDoc(doc(db, DEPARTMENTS_COLLECTION, docId), data);
    } else {
      await addDoc(collection(db, DEPARTMENTS_COLLECTION), data);
    }
    logAction("dept_save", `${docId ? "ແກ້ໄຂ" : "ເພີ່ມ"}ພະແນກ "${data.name}" (${data.positions.length} ຕຳແໜ່ງ)`,
      { targetType: "department", targetId: docId || "", targetLabel: data.name });
    setStatus($("dept-form-status"), "ບັນທຶກຮຽບຮ້ອຍ", "ok");
    await loadDepartments();
    await loadBranches();
    setTimeout(closeDeptModal, 700);
  } catch (err){
    console.error(err);
    setStatus($("dept-form-status"), "ບັນທຶກບໍ່ສຳເລັດ: " + err.message, "err");
  } finally {
    $("dept-save").disabled = false;
  }
});

/* ==========================================================================
   BRANCHES — ສາຂາ/ແຂວງ  (ຈັດການແຍກ "ໃຜສາຂາມັນ")
   ແຕ່ລະສາຂາເລືອກເອງວ່າ "ມີ" ຕຳແໜ່ງໃດແດ່ ໂດຍອ້າງອີງ position.id ຈາກຄັງຕຳແໜ່ງ
   ຂອງທັງອົງກອນ (ແທັບ "ຈັດການພະແນກ") ແລ້ວໃສ່ຈຳນວນອັດຕາທີ່ຕ້ອງການຮັບ
     count = 0  →  ສາຂາມີຕຳແໜ່ງນີ້ ແຕ່ຍັງບໍ່ເປີດຮັບ (ຜູ້ສົນໃຈຝາກປະຫວັດໄວ້ໄດ້)
     count ≥ 1  →  ເປີດຮັບ N ອັດຕາ
   ຕຳແໜ່ງທີ່ບໍ່ໄດ້ເພີ່ມໄວ້ໃນສາຂາ = ຈະບໍ່ສະແດງໃນສາຂານັ້ນເລີຍ
   ========================================================================== */
let branches = [];

async function loadBranches(){
  const listEl = $("branch-admin-list");
  listEl.innerHTML = `<p class="admin-loading">ກຳລັງໂຫຼດຂໍ້ມູນສາຂາ...</p>`;
  try {
    const snap = await getDocs(query(collection(db, BRANCHES_COLLECTION), orderBy("order")));
    branches = snap.docs.map(d => ({ docId: d.id, ...d.data() }));
    branches.forEach(migrateBranchShape);
    renderBranchList();
  } catch (err){
    console.error(err);
    listEl.innerHTML = `<p class="admin-error">ໂຫຼດຂໍ້ມູນບໍ່ສຳເລັດ: ${escapeHtml(err.message)}</p>`;
  }
}

/* ຂໍ້ມູນເກົ່າທີ່ເກັບເປັນ positionIds: ["pos1","pos2"] → ແປງເປັນ openings ອັດຕະໂນມັດ
   (ຄ່າເລີ່ມຕົ້ນ count = 0 ໝາຍເຖິງ "ມີຕຳແໜ່ງ ແຕ່ຍັງບໍ່ເປີດຮັບ") */
/* ຂໍ້ມູນເກົ່າທີ່ເກັບເປັນ positionIds: ["pos1","pos2"] → ແປງເປັນ openings ອັດຕະໂນມັດ
   (ຄ່າເລີ່ມຕົ້ນ count = 0 ໝາຍເຖິງ "ມີຕຳແໜ່ງ ແຕ່ຍັງບໍ່ເປີດຮັບ") */
function migrateBranchShape(b){
  if(!Array.isArray(b.openings)){
    b.openings = Array.isArray(b.positionIds)
      ? b.positionIds.map(id => ({ posId: id, count: 0, countM: 0, countF: 0, countAny: 0, deadline: "" }))
      : [];
  }
  b.openings = b.openings
    .filter(op => op && op.posId)
    .map(op => {
      const totalCount = Math.max(0, Number(op.count) || 0);
      return { 
        posId: op.posId, 
        count: totalCount,
        countM: Math.max(0, Number(op.countM) || 0),
        countF: Math.max(0, Number(op.countF) || 0),
        // ถ้าเป็นข้อมูลเก่า (ไม่มี countM, countF) จะเอายอดรวมไปใส่ใน countAny
        countAny: op.countAny !== undefined ? Math.max(0, Number(op.countAny) || 0) : ((!op.countM && !op.countF) ? totalCount : 0),
        deadline: op.deadline || ""  
      };
    });
  return b;
}

/* ---------- ຄັງຕຳແໜ່ງທັງອົງກອນ (ດຶງມາຈາກທຸກພະແນກ) ---------- */
function catalogPositions(){
  const out = [];
  departments.forEach(d => (d.positions || []).forEach(p => {
    if(p.active === false) return;
    out.push({ ...p, deptName: d.name, deptCode: d.code });
  }));
  return out;
}

function findPosition(posId){
  for(const d of departments){
    const p = (d.positions || []).find(x => x.id === posId);
    if(p) return { ...p, deptName: d.name, deptCode: d.code };
  }
  return null;
}

function branchSummaryText(b){
  const ops = b.openings || [];
  const listed = b.allPositions ? catalogPositions().length : ops.length;
  const hiring = ops.filter(o => Number(o.count) > 0).length;
  const seats  = ops.reduce((sum, o) => sum + (Number(o.count) || 0), 0);
  return `ມີ ${listed} ຕຳແໜ່ງ · ເປີດຮັບ ${hiring} ຕຳແໜ່ງ (${seats} ອັດຕາ)`;
}

function renderBranchList(){
  const listEl = $("branch-admin-list");
  if(!branches.length){
    listEl.innerHTML = `
      <div class="admin-empty">
        <p>ຍັງບໍ່ມີຂໍ້ມູນສາຂາໃນ Firestore</p>
        <p class="admin-empty-sub">ໜ້າເວັບສາທາລະນະຈະສະແດງຂໍ້ມູນຕັ້ງຕົ້ນ (${DEFAULT_BRANCHES.length} ສາຂາ) ໄປພາງກ່ອນ ຈົນກວ່າຈະມີຂໍ້ມູນແທ້ໃນລະບົບ — ກົດ "+ ເພີ່ມສາຂາໃໝ່" ດ້ານເທິງເພື່ອເລີ່ມ</p>
      </div>`;
    return;
  }
  listEl.innerHTML = branches.map((b, idx) => `
    <div class="dept-admin-card" data-docid="${escapeHtml(b.docId)}">
      <div class="dept-admin-main">
        <span class="dept-code">${escapeHtml(b.code || "—")}</span>
        <div class="dept-admin-info">
          <h3>${escapeHtml(b.name || "(ບໍ່ມີຊື່)")}</h3>
          <div class="dept-admin-meta">
            <span>ລຳດັບ: ${b.order ?? "-"}</span>
            <span>${branchSummaryText(b)}</span>
            ${b.allPositions ? `<span>ສະແດງທຸກຕຳແໜ່ງໃນຄັງ</span>` : ""}
          </div>
        </div>
      </div>
      <div class="dept-admin-actions">
        <button class="btn btn--ghost btn--sm" data-move="up" ${idx === 0 ? "disabled" : ""} title="ເລື່ອນຂຶ້ນ">↑</button>
        <button class="btn btn--ghost btn--sm" data-move="down" ${idx === branches.length - 1 ? "disabled" : ""} title="ເລື່ອນລົງ">↓</button>
        <button class="btn btn--ghost btn--sm" data-action="edit">ແກ້ໄຂ</button>
        <button class="btn btn--danger btn--sm" data-action="delete">ລຶບ</button>
      </div>
    </div>
  `).join("");

  listEl.querySelectorAll(".dept-admin-card").forEach(card => {
    const docId = card.dataset.docid;
    card.querySelector('[data-action="edit"]').addEventListener("click", () => openBranchModal(docId));
    card.querySelector('[data-action="delete"]').addEventListener("click", () => deleteBranch(docId));
    card.querySelector('[data-move="up"]').addEventListener("click", () => moveBranch(docId, -1));
    card.querySelector('[data-move="down"]').addEventListener("click", () => moveBranch(docId, +1));
  });
}

async function moveBranch(docId, dir){
  const idx = branches.findIndex(b => b.docId === docId);
  const swapIdx = idx + dir;
  if(idx < 0 || swapIdx < 0 || swapIdx >= branches.length) return;
  const a = branches[idx], b = branches[swapIdx];
  const orderA = a.order ?? idx + 1, orderB = b.order ?? swapIdx + 1;
  try {
    await Promise.all([
      updateDoc(doc(db, BRANCHES_COLLECTION, a.docId), { order: orderB }),
      updateDoc(doc(db, BRANCHES_COLLECTION, b.docId), { order: orderA })
    ]);
    logAction("branch_reorder", `ສະຫຼັບລຳດັບສາຂາ "${a.name}" ກັບ "${b.name}"`,
      { targetType: "branch", targetId: a.docId, targetLabel: a.name });
    await loadBranches();
  } catch (err){
    console.error(err);
    setStatus($("branch-status"), "ສະຫຼັບລຳດັບບໍ່ສຳເລັດ: " + err.message, "err");
  }
}

async function deleteBranch(docId){
  const b = branches.find(x => x.docId === docId);
  if(!b) return;
  const ok = confirm(`ຢືນຢັນລຶບສາຂາ "${b.name}" ?\nໜ້າເວັບສາທາລະນະຈະບໍ່ສະແດງແທັບສາຂານີ້ອີກ\n(ຄັງຕຳແໜ່ງຂອງພະແນກຈະບໍ່ຖືກລຶບ)`);
  if(!ok) return;
  try {
    await deleteDoc(doc(db, BRANCHES_COLLECTION, docId));
    logAction("branch_delete", `ລຶບສາຂາ "${b.name}"`,
      { targetType: "branch", targetId: docId, targetLabel: b.name });
    setStatus($("branch-status"), `ລຶບສາຂາ "${b.name}" ຮຽບຮ້ອຍ`, "ok");
    await loadBranches();
  } catch (err){
    console.error(err);
    setStatus($("branch-status"), "ລຶບບໍ່ສຳເລັດ: " + err.message, "err");
  }
}

/* ==========================================================================
   BRANCH MODAL — ເລືອກຕຳແໜ່ງທີ່ສາຂານີ້ມີ + ໃສ່ຈຳນວນອັດຕາ
   ========================================================================== */
const branchOverlay = $("branch-overlay");
const branchAllPositionsCheck = $("branch-all-positions");
const branchPositionsContainer = $("branch-positions-container");

/* <option> ຂອງຕຳແໜ່ງ ຈັດກຸ່ມຕາມພະແນກ */
function getPositionOptionsHtml(selectedPosId = ""){
  let html = '<option value="">— ເລືອກຕຳແໜ່ງ —</option>';
  departments.forEach(d => {
    const list = (d.positions || []).filter(p => p.active !== false);
    if(!list.length) return;
    html += `<optgroup label="${escapeHtml(d.name || d.code || "")}">`;
    list.forEach(p => {
      const sel = (p.id === selectedPosId) ? "selected" : "";
      html += `<option value="${escapeHtml(p.id)}" ${sel}>${escapeHtml(p.title)}</option>`;
    });
    html += `</optgroup>`;
  });
  return html;
}

function branchOpeningRowHtml(op = {}){
  const orphan = op.posId && !findPosition(op.posId);
  // ดึงค่าเดิมมาแสดง ถ้าเป็นข้อมูลเก่าที่มีแค่ count ระบบจะนำไปใส่ในช่อง 'ชาย-หญิง ໄດ້ໝົດ'
  const m = Math.max(0, Number(op.countM) || 0);
  const f = Math.max(0, Number(op.countF) || 0);
  const any = (m === 0 && f === 0 && !op.countAny && op.count > 0) 
              ? op.count 
              : Math.max(0, Number(op.countAny) || 0);

  return `
    <div class="branch-opening-block field-grid" style="margin-bottom:1rem;border-bottom:1px dashed #e2e8f0;padding-bottom:1rem;display:flex;flex-direction:column;gap:10px;">
      
      <div style="display:grid;grid-template-columns:2fr 1fr auto;gap:10px;align-items:end;">
        <label class="field" style="margin-bottom:0;">
          <span>ຕຳແໜ່ງ <em>*</em></span>
          <select class="bo-pos-id">
            ${getPositionOptionsHtml(op.posId)}
            ${orphan ? `<option value="${escapeHtml(op.posId)}" selected>(ຕຳແໜ່ງນີ້ຖືກລຶບອອກຈາກຄັງແລ້ວ)</option>` : ""}
          </select>
        </label>
        <label class="field" style="margin-bottom:0;">
          <span>ວັນທີປິດຮັບ</span>
          <input type="date" class="bo-deadline" value="${escapeHtml(op.deadline || "")}">
        </label>
        <button type="button" class="btn btn--danger" data-remove-opening style="margin-bottom:2px;">ລຶບ</button>
      </div>
      
      <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px;background:#f8fafc;padding:12px;border-radius:8px;border:1px solid #e2e8f0;">
        <label class="field" style="margin-bottom:0;">
          <span style="font-size:12px;">ຮັບເພົດຊາຍ (ຄົນ)</span>
          <input type="number" class="bo-count-m" value="${m}" min="0" step="1">
        </label>
        <label class="field" style="margin-bottom:0;">
          <span style="font-size:12px;">ຮັບເພົດຍິງ (ຄົນ)</span>
          <input type="number" class="bo-count-f" value="${f}" min="0" step="1">
        </label>
        <label class="field" style="margin-bottom:0;">
          <span style="font-size:12px;">ຊາຍ-ຍິງ ໄດ້ໝົດ (ຄົນ)</span>
          <input type="number" class="bo-count-any" value="${any}" min="0" step="1">
        </label>
      </div>

    </div>
  `;
}

function addOpeningRow(op = {}){
  branchPositionsContainer.insertAdjacentHTML("beforeend", branchOpeningRowHtml(op));
  const block = branchPositionsContainer.lastElementChild;
  block.querySelector("[data-remove-opening]").addEventListener("click", () => {
    block.remove();
    updateBranchOpeningsSummary();
  });
  // ตรวจจับการเปลี่ยนค่าของ 3 ช่องใหม่ เพื่อบวกรวมยอดทันที
  block.querySelector(".bo-count-m").addEventListener("input", updateBranchOpeningsSummary);
  block.querySelector(".bo-count-f").addEventListener("input", updateBranchOpeningsSummary);
  block.querySelector(".bo-count-any").addEventListener("input", updateBranchOpeningsSummary);
  block.querySelector(".bo-pos-id").addEventListener("change", updateBranchOpeningsSummary);
  updateBranchOpeningsSummary();
  return block;
}

function currentOpeningsFromDom(){
  const seen = new Set();
  return [...branchPositionsContainer.querySelectorAll(".branch-opening-block")]
    .map(block => {
      const m = Math.max(0, Number(block.querySelector(".bo-count-m").value) || 0);
      const f = Math.max(0, Number(block.querySelector(".bo-count-f").value) || 0);
      const any = Math.max(0, Number(block.querySelector(".bo-count-any").value) || 0);
      return {
        posId: block.querySelector(".bo-pos-id").value,
        countM: m,
        countF: f,
        countAny: any,
        count: m + f + any, // บวกรวมยอดอัตโนมัติ เพื่อให้ระบบเดิมทำงานต่อได้
        deadline: block.querySelector(".bo-deadline").value.trim() 
      };
    })
    .filter(op => {
      if(!op.posId || seen.has(op.posId)) return false; 
      seen.add(op.posId);
      return true;
    });
}

function updateBranchOpeningsSummary(){
  const el = $("branch-openings-summary");
  if(!el) return;
  const ops = currentOpeningsFromDom();
  const hiring = ops.filter(o => o.count > 0).length;
  const seats  = ops.reduce((s, o) => s + o.count, 0);
  el.textContent = `ລວມ ${ops.length} ຕຳແໜ່ງ · ເປີດຮັບ ${hiring} ຕຳແໜ່ງ (${seats} ອັດຕາ) · ອີກ ${ops.length - hiring} ຕຳແໜ່ງໄວ້ຝາກປະຫວັດ`;
}

/* ປຸ່ມ "+ ເພີ່ມການເປີດຮັບ" */
$("add-branch-opening-btn").addEventListener("click", () => addOpeningRow({}));

/* ປຸ່ມ "+ ເພີ່ມທຸກຕຳແໜ່ງໃນຄັງ" — ໃສ່ໃຫ້ຄົບທຸກຕຳແໜ່ງດ້ວຍ count = 0 ແລ້ວຄ່ອຍປັບເອງ */
$("add-branch-all-positions-btn")?.addEventListener("click", () => {
  const already = new Set(currentOpeningsFromDom().map(o => o.posId));
  const missing = catalogPositions().filter(p => !already.has(p.id));
  if(!missing.length){
    setStatus($("branch-form-status"), "ຄົບທຸກຕຳແໜ່ງໃນຄັງແລ້ວ", "ok");
    return;
  }
  missing.forEach(p => addOpeningRow({ posId: p.id, count: 0 }));
  setStatus($("branch-form-status"), `ເພີ່ມອີກ ${missing.length} ຕຳແໜ່ງ (ຈຳນວນ = 0) — ປັບຈຳນວນແລ້ວກົດບັນທຶກ`, "ok");
});

function openBranchModal(docId = null){
  const b = docId ? branches.find(x => x.docId === docId) : null;
  $("branch-modal-title").textContent = b ? `ແກ້ໄຂສາຂາ: ${b.name}` : "ເພີ່ມສາຂາໃໝ່";
  $("branch-doc-id").value = b ? b.docId : "";
  $("branch-code").value = b?.code || "";
  $("branch-name").value = b?.name || "";
  $("branch-order").value = b?.order ?? (branches.length + 1);
  branchAllPositionsCheck.checked = !!b?.allPositions;

  branchPositionsContainer.innerHTML = "";
  (b?.openings || []).forEach(op => addOpeningRow(op));
  updateBranchOpeningsSummary();

  setStatus($("branch-form-status"), "");
  branchOverlay.hidden = false;
  document.body.style.overflow = "hidden";
  $("branch-code").focus();
}

function closeBranchModal(){
  branchOverlay.hidden = true;
  document.body.style.overflow = "";
}

$("add-branch-btn").addEventListener("click", () => openBranchModal(null));
$("branch-close").addEventListener("click", closeBranchModal);
branchOverlay.addEventListener("click", e => { if(e.target === branchOverlay) closeBranchModal(); });
document.addEventListener("keydown", e => { if(e.key === "Escape" && !branchOverlay.hidden) closeBranchModal(); });

/* ບັນທຶກສາຂາ — ມີ handler ອັນດຽວເທົ່ານັ້ນ (ຢ່າເພີ່ມອັນທີສອງ ຈະທັບກັນເອງ) */
$("branch-form").addEventListener("submit", async e => {
  e.preventDefault();
  const docId = $("branch-doc-id").value;
  const code = $("branch-code").value.trim();
  const name = $("branch-name").value.trim();
  if(!code || !name){
    setStatus($("branch-form-status"), "ກະລຸນາປ້ອນລະຫັດສາຂາ ແລະ ຊື່ສາຂາ", "err");
    return;
  }

  const openings = currentOpeningsFromDom();
  const data = {
    code: code.toUpperCase(),
    name,
    order: Number($("branch-order").value) || branches.length + 1,
    allPositions: branchAllPositionsCheck.checked,
    openings
  };

  $("branch-save").disabled = true;
  setStatus($("branch-form-status"), "ກຳລັງບັນທຶກ...");
  try {
    if(docId){
      await setDoc(doc(db, BRANCHES_COLLECTION, docId), data);
    } else {
      await addDoc(collection(db, BRANCHES_COLLECTION), data);
    }
    const seats = openings.reduce((s, o) => s + o.count, 0);
    logAction("branch_save", `${docId ? "ແກ້ໄຂ" : "ເພີ່ມ"}ສາຂາ "${data.name}" (${openings.length} ຕຳແໜ່ງ · ${seats} ອັດຕາ)`,
      { targetType: "branch", targetId: docId || "", targetLabel: data.name });
    setStatus($("branch-form-status"), `ບັນທຶກຮຽບຮ້ອຍ (${openings.length} ຕຳແໜ່ງ · ${seats} ອັດຕາ)`, "ok");
    await loadBranches();
    setTimeout(closeBranchModal, 700);
  } catch (err){
    console.error(err);
    setStatus($("branch-form-status"), "ບັນທຶກບໍ່ສຳເລັດ: " + err.message, "err");
  } finally {
    $("branch-save").disabled = false;
  }
});

/* ==========================================================================
   APPLICATIONS — ดูใบสมัคร / เปลี่ยนสถานะ / ลบ
   ========================================================================== */
const STATUS_OPTIONS = [
  { value: "new",         label: "ໃໝ່" },
  { value: "reviewing",   label: "ກຳລັງພິຈາລະນາ" },
  { value: "interviewed", label: "ສຳພາດແລ້ວ" },
  { value: "accepted",    label: "ຮັບເຂົ້າເຮັດວຽກ" },
  { value: "rejected",    label: "ບໍ່ຜ່ານ" }
];
let applications = [];
const NO_BRANCH = "__none__";   // ໃບສະໝັກເກົ່າທີ່ບໍ່ໄດ້ບັນທຶກສາຂາໄວ້
const appFilters = { branch: "", dept: "", status: "", cond: "", q: "", sort: "newest", view: "active" };

/* ໃບສະໝັກທີ່ "ຍົກເລີກ" ແລ້ວ — ບໍ່ລຶບຈິງ ແຕ່ໝາຍ archived ໄວ້ ເພື່ອເປີດເບິ່ງຍ້ອນຫຼັງ / ກູ້ຄືນໄດ້ */
const isArchived = a => a.archived === true;
const activeApps = () => applications.filter(a => !isArchived(a));
const viewApps = () => applications.filter(a => isArchived(a) === (appFilters.view === "archived"));

/* ຊື່ສາຂາ / ພະແນກ ຂອງໃບສະໝັກ (ຮອງຮັບຂໍ້ມູນເກົ່າທີ່ບໍ່ມີຟິວ branch) */
function appBranchKey(a){ return (a.branch || "").trim() || NO_BRANCH; }
function appBranchLabel(a){ return (a.branch || "").trim() || "ບໍ່ໄດ້ລະບຸສາຂາ"; }

/* ເງື່ອນໄຂອົງກອນ — HR ໂທຢືນຢັນກັບຜູ້ສະໝັກ ແລ້ວໝາຍໄວ້ (ແຍກຕ່າງຫາກຈາກ status)
   applications/{id}.conditionsAccepted = true (ຮັບໄດ້) / false (ຮັບບໍ່ໄດ້) / ບໍ່ມີ (ຍັງບໍ່ໄດ້ໂທ) */
const condKey = a => a.conditionsAccepted === true ? "yes" : a.conditionsAccepted === false ? "no" : "pending";
const COND_LABEL = { yes: "✓ ຮັບເງື່ອນໄຂໄດ້", no: "✗ ຮັບເງື່ອນໄຂບໍ່ໄດ້", pending: "ຍັງບໍ່ໄດ້ໂທຢືນຢັນ" };
const condBadgeHtml = a => `<span class="cond-badge cond-badge--${condKey(a)}">${COND_LABEL[condKey(a)]}</span>`;

/* ລຳດັບສຳພາດ (interviewOrder) — ຕົວເລກນ້ອຍ = ສຳພາດກ່ອນ, ບໍ່ມີ = ຍັງບໍ່ໄດ້ຈັດຄິວ */
const queueNo = a => (Number.isFinite(a.interviewOrder) && a.interviewOrder > 0) ? a.interviewOrder : null;
const submittedMs = a => a.submittedAt?.toMillis?.() || 0;
function byQueue(x, y){
  const qx = queueNo(x), qy = queueNo(y);
  /* ເລກຄິວນັບໃໝ່ທຸກວັນ → ຮຽງຕາມວັນກ່ອນ */
  if(qx !== null && qy !== null) return String(x.interviewDate || "").localeCompare(String(y.interviewDate || ""))
    || (qx - qy) || (submittedMs(x) - submittedMs(y));
  if(qx !== null) return -1;
  if(qy !== null) return 1;
  return submittedMs(y) - submittedMs(x);
}

function filteredApplications(){
  const q = appFilters.q.trim().toLowerCase();
  const list = viewApps().filter(a => {
    if(appFilters.branch && appBranchKey(a) !== appFilters.branch) return false;
    if(appFilters.dept && (a.department || "") !== appFilters.dept) return false;
    if(appFilters.status && (a.status || "new") !== appFilters.status) return false;
    if(appFilters.cond && condKey(a) !== appFilters.cond) return false;
    if(q){
      const hay = [a.name, a.email, a.phone, a.position, a.department, a.branch]
        .filter(Boolean).join(" ").toLowerCase();
      if(!hay.includes(q)) return false;
    }
    return true;
  });
  return appFilters.sort === "queue" ? list.sort(byQueue) : list;
}

/* ເຕີມຕົວເລືອກໃນຕົວກອງ ຈາກຂໍ້ມູນຈິງທີ່ມີຢູ່ + ລາຍຊື່ສາຂາໃນລະບົບ */
function renderAppFilterOptions(){
  const branchCounts = new Map();
  const deptCounts = new Map();
  const base = viewApps();
  base.forEach(a => {
    const bk = appBranchKey(a);
    branchCounts.set(bk, (branchCounts.get(bk) || 0) + 1);
    const d = a.department || "";
    if(d) deptCounts.set(d, (deptCounts.get(d) || 0) + 1);
  });
  /* ສາຂາທີ່ມີໃນລະບົບ ແຕ່ຍັງບໍ່ມີໃບສະໝັກ ກໍ່ໃຫ້ເລືອກໄດ້ (ຈະສະແດງ 0) */
  (branches || []).forEach(b => {
    if(b.name && !branchCounts.has(b.name)) branchCounts.set(b.name, 0);
  });

  const branchSel = $("filter-branch");
  branchSel.innerHTML = `<option value="">ທຸກສາຂາ (${base.length})</option>` +
    [...branchCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([key, n]) => {
        const label = key === NO_BRANCH ? "ບໍ່ໄດ້ລະບຸສາຂາ" : key;
        return `<option value="${escapeHtml(key)}">${escapeHtml(label)} (${n})</option>`;
      }).join("");
  branchSel.value = appFilters.branch;

  const deptSel = $("filter-dept");
  deptSel.innerHTML = `<option value="">ທຸກພະແນກ</option>` +
    [...deptCounts.entries()].sort((a, b) => b[1] - a[1])
      .map(([key, n]) => `<option value="${escapeHtml(key)}">${escapeHtml(key)} (${n})</option>`).join("");
  deptSel.value = appFilters.dept;

  const statusSel = $("filter-status");
  statusSel.innerHTML = `<option value="">ທຸກສະຖານະ</option>` +
    STATUS_OPTIONS.map(o => {
      const n = base.filter(a => (a.status || "new") === o.value).length;
      return `<option value="${o.value}">${o.label} (${n})</option>`;
    }).join("");
  statusSel.value = appFilters.status;

  const condSel = $("filter-cond");
  condSel.innerHTML = `<option value="">ທັງໝົດ</option>` +
    ["pending", "yes", "no"].map(k => {
      const n = base.filter(a => condKey(a) === k).length;
      return `<option value="${k}">${COND_LABEL[k]} (${n})</option>`;
    }).join("");
  condSel.value = appFilters.cond;

  /* ປຸ່ມສະຫຼັບ ປັດຈຸບັນ / ຍົກເລີກແລ້ວ */
  const nActive = activeApps().length;
  $("view-active-count").textContent = nActive;
  $("view-archived-count").textContent = applications.length - nActive;
  $("app-count").textContent = nActive ? `(${nActive})` : "";
}


async function loadApplications(){
  const listEl = $("apps-list");
  listEl.innerHTML = `<p class="admin-loading">ກຳລັງໂຫຼດໃບສະໝັກ...</p>`;
  try {
    const snap = await getDocs(query(collection(db, APPLICATIONS_COLLECTION), orderBy("submittedAt", "desc")));
    applications = snap.docs.map(d => ({ docId: d.id, ...d.data() }));
    renderAppFilterOptions();
    renderApplications();
    applicationsLoaded = true;
    renderQueueBoard();
  } catch (err){
    console.error(err);
    listEl.innerHTML = `<p class="admin-error">ໂຫຼດໃບສະໝັກບໍ່ສຳເລັດ: ${escapeHtml(err.message)}</p>`;
  }
}

function formatDate(ts){
  if(!ts?.toDate) return "-";
  const dt = ts.toDate();
  return `${laoDate(dt)} ${laoTime(dt)}`;
}


/* คำตอบจากช่องกรอกที่ admin สร้างเอง (schema ใหม่: a.answers = {label: value}) */
function renderAnswers(a){
  const entries = Object.entries(a.answers || {}).filter(([, v]) => v);
  if(!entries.length) return "";
  return `<details class="app-message"><summary>ຂໍ້ມູນເພີ່ມເຕີມ (${entries.length} ລາຍການ)</summary>
    <dl class="app-answers">${entries.map(([k, v]) =>
      `<div><dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd></div>`).join("")}</dl>
  </details>`;
}

/* ==========================================================================
   ຮູບຜູ້ສະໝັກ (3x4) — ດຶງມາຈາກໄຟລ໌ແນບ
   ໃຫ້ຄວາມສຳຄັນກັບຮູບທີ່ມີຄຳວ່າ 3x4 ກ່ອນ ຈຶ່ງບໍ່ໄປເອົາຮູບບັດປະຈຳຕົວມາສະແດງແທນ
   ========================================================================== */
const APP_IMAGE_RE = /\.(jpe?g|png|webp|gif|bmp|heic|heif)(\?|$)/i;

function findApplicantPhoto(a){
  const files = (a.attachments || []).filter(att => att && att.url);
  const images = files.filter(att =>
    APP_IMAGE_RE.test(att.name || "") || APP_IMAGE_RE.test(att.url || ""));
  if(!images.length) return null;
  const portrait = images.find(att => /3\s*[xX×]\s*4|ຮູບຂອງທ່ານ|photo/i.test(att.label || ""));
  return portrait || images[0];
}

function renderApplicantPhoto(a){
  const photo = findApplicantPhoto(a);
  if(!photo){
    return `<div class="app-photo app-photo--empty">ບໍ່ມີ<br>ຮູບຖ່າຍ</div>`;
  }
  return `<div class="app-photo" data-photo="${escapeHtml(photo.url)}" title="ກົດເພື່ອເບິ່ງຮູບຂະໜາດເຕັມ">
    <img src="${escapeHtml(photo.url)}" alt="ຮູບຂອງ ${escapeHtml(a.name || "")}" loading="lazy">
  </div>`;
}

/* ไฟล์แนบ — รองรับทั้ง schema ใหม่ (a.attachments) และเก่า (a.resumeUrl/portfolioUrl) */
function renderAttachmentLinks(a){
  const links = [];
  (a.attachments || []).forEach(att => {
    links.push(`<a href="${escapeHtml(att.url)}" target="_blank" rel="noopener" class="btn btn--ghost btn--sm">${escapeHtml(att.label)} ↗</a>`);
  });
  if(a.resumeUrl && !(a.attachments || []).length){
    links.push(`<a href="${escapeHtml(a.resumeUrl)}" target="_blank" rel="noopener" class="btn btn--ghost btn--sm">ເປີດເຣຊູເມ (PDF) ↗</a>`);
  }
  if(a.portfolioUrl){
    links.push(`<a href="${escapeHtml(a.portfolioUrl)}" target="_blank" rel="noopener" class="btn btn--ghost btn--sm">ພອດໂຟລິໂອ ↗</a>`);
  }
  return links.length ? links.join("") : `<span class="app-nolink">ບໍ່ມີໄຟລ໌ແນບ</span>`;
}

/* ແບ່ງໜ້າ — ວາດບັດ (ແລະ ໂຫຼດຮູບ) ສະເພາະໜ້າທີ່ເບິ່ງຢູ່ */
const appPaging = { page: 1, size: 10, sig: "" };

function renderAppsPager(total, pages){
  const pager = $("apps-pager");
  if(pages <= 1){ pager.innerHTML = ""; return; }
  const p = appPaging.page;
  /* ສະແດງເລກໜ້າຮອບໆໜ້າປັດຈຸບັນ: 1 … 4 5 [6] 7 8 … 20 */
  const nums = [...new Set([1, p - 2, p - 1, p, p + 1, p + 2, pages])]
    .filter(n => n >= 1 && n <= pages).sort((a, b) => a - b);
  let html = `<button type="button" class="btn btn--ghost btn--sm" data-app-page="${p - 1}" ${p <= 1 ? "disabled" : ""}>‹ ກ່ອນໜ້າ</button>`;
  nums.forEach((n, i) => {
    if(i && n - nums[i - 1] > 1) html += `<span class="apps-pager-gap">…</span>`;
    html += `<button type="button" class="apps-pager-num ${n === p ? "is-active" : ""}" data-app-page="${n}">${n}</button>`;
  });
  html += `<button type="button" class="btn btn--ghost btn--sm" data-app-page="${p + 1}" ${p >= pages ? "disabled" : ""}>ຖັດໄປ ›</button>`;
  pager.innerHTML = html;
}

function renderApplications(){
  const listEl = $("apps-list");
  const allList = filteredApplications();
  const hasFilter = appFilters.branch || appFilters.dept || appFilters.status || appFilters.cond || appFilters.q.trim();

  /* ປ່ຽນຕົວກອງ / ການຮຽງ / ໝວດ → ກັບໄປໜ້າ 1 (ປ່ຽນສະຖານະໃບດຽວ ບໍ່ເດັ້ງໜ້າ) */
  const sig = JSON.stringify(appFilters);
  if(sig !== appPaging.sig){ appPaging.sig = sig; appPaging.page = 1; }
  const pages = Math.max(1, Math.ceil(allList.length / appPaging.size));
  appPaging.page = Math.min(Math.max(1, appPaging.page), pages);
  const from = (appPaging.page - 1) * appPaging.size;
  const list = allList.slice(from, from + appPaging.size);
  renderAppsPager(allList.length, pages);

  const base = viewApps();
  const archivedView = appFilters.view === "archived";
  $("apps-filter-summary").textContent = base.length
    ? (allList.length
        ? `ສະແດງ ${from + 1}–${from + list.length} ຈາກ ${allList.length}${allList.length !== base.length ? ` (ທັງໝົດ ${base.length})` : ""} ໃບສະໝັກ${archivedView ? "ທີ່ຍົກເລີກແລ້ວ" : ""}`
        : `ສະແດງ 0 ຈາກທັງໝົດ ${base.length} ໃບສະໝັກ`)
    : "";

  if(!base.length){
    listEl.innerHTML = archivedView
      ? `<div class="admin-empty"><p>ຍັງບໍ່ມີໃບສະໝັກທີ່ຖືກຍົກເລີກ</p></div>`
      : `<div class="admin-empty"><p>ຍັງບໍ່ມີໃບສະໝັກເຂົ້າມາ</p></div>`;
    return;
  }
  if(!list.length){
    listEl.innerHTML = `<div class="admin-empty"><p>ບໍ່ພົບໃບສະໝັກທີ່ກົງກັບຕົວກອງ</p>
      ${hasFilter ? `<p class="admin-empty-sub">ລອງກົດ "ລ້າງຕົວກອງ" ເພື່ອເບິ່ງທັງໝົດ</p>` : ""}</div>`;
    return;
  }
  listEl.innerHTML = list.map(a => `
    <div class="app-card ${isArchived(a) ? "is-archived" : ""}" data-docid="${escapeHtml(a.docId)}">
      ${isArchived(a) ? `<div class="archived-note">🗄️ ຍົກເລີກໃບສະໝັກແລ້ວ · ${formatDate(a.archivedAt)}${
          a.archivedBy ? ` · ໂດຍ ${escapeHtml(a.archivedBy)}` : ""}${
          a.archiveReason ? `<br>ເຫດຜົນ: ${escapeHtml(a.archiveReason)}` : ""}</div>` : ""}
      <div class="app-card-row">
      ${renderApplicantPhoto(a)}
      <div class="app-card-main">
        <div class="app-card-top">
          ${queueNo(a) !== null ? `<span class="queue-badge">${isDayKey(a.interviewDate) ? `${escapeHtml(dayLabel(a.interviewDate))} · ` : ""}ຄິວທີ ${queueNo(a)}${a.interviewTime ? ` · 🕘 ${escapeHtml(a.interviewTime)}` : ""}${a.interviewMode === "online" ? " · 💻 Online" : ""}</span>` : ""}
          <h3>${escapeHtml(a.name)}</h3>
          <span class="app-status app-status--${escapeHtml(a.status || "new")}">${escapeHtml(STATUS_OPTIONS.find(s => s.value === a.status)?.label || a.status || "ໃໝ່")}</span>
          ${condBadgeHtml(a)}
        </div>
        <p class="app-position">${escapeHtml(a.position)} — ${escapeHtml(a.department)}
          ${a.advanceProfile ? '<span class="app-status" style="background:var(--brass-soft);color:var(--gold-text);margin-left:8px">ຝາກປະຫວັດລ່ວງໜ້າ</span>' : ""}</p>
        <div class="app-meta">
          <span><b>🏢 ສາຂາ: ${escapeHtml(appBranchLabel(a))}</b></span>
          <span>📧 ${escapeHtml(a.email)}</span>
          <span>📞 ${escapeHtml(a.phone)}</span>
          <span>🕐 ${formatDate(a.submittedAt)}</span>
          ${a.experience ? `<span>ປະສົບການ: ${escapeHtml(a.experience)}</span>` : ""}
          ${condKey(a) !== "pending" && a.conditionsCheckedBy
            ? `<span>☎️ HR ຢືນຢັນໂດຍ ${escapeHtml(a.conditionsCheckedBy)} · ${formatDate(a.conditionsCheckedAt)}</span>` : ""}
        </div>
        ${renderAnswers(a)}
        ${a.coverMessage ? `<details class="app-message"><summary>ຂໍ້ຄວາມຈາກຜູ້ສະໝັກ</summary><p>${escapeHtml(a.coverMessage)}</p></details>` : ""}
        <div class="app-links">
          ${renderAttachmentLinks(a)}
        </div>
      </div>
      </div>
      <div class="app-card-actions">
        ${isArchived(a) ? `
        <button class="btn btn--primary btn--sm" data-action="restore-app">↩ ກູ້ຄືນໃບສະໝັກ</button>
        ` : `
        <div class="cond-control" role="group" aria-label="ເງື່ອນໄຂອົງກອນ (HR ໂທຢືນຢັນ)">
          <span class="cond-control-label">ເງື່ອນໄຂອົງກອນ (HR ໂທຢືນຢັນ)</span>
          <div class="cond-control-btns">
            <button type="button" class="cond-btn cond-btn--yes ${condKey(a) === "yes" ? "is-on" : ""}" data-cond="yes"
                    title="${condKey(a) === "yes" ? "ກົດອີກຄັ້ງເພື່ອລ້າງ" : "ຜູ້ສະໝັກຮັບເງື່ອນໄຂໄດ້"}">✓ ຮັບໄດ້</button>
            <button type="button" class="cond-btn cond-btn--no ${condKey(a) === "no" ? "is-on" : ""}" data-cond="no"
                    title="${condKey(a) === "no" ? "ກົດອີກຄັ້ງເພື່ອລ້າງ" : "ຜູ້ສະໝັກຮັບເງື່ອນໄຂບໍ່ໄດ້"}">✗ ຮັບບໍ່ໄດ້</button>
          </div>
        </div>
        <select class="app-status-select">
          ${STATUS_OPTIONS.map(s => `<option value="${s.value}" ${s.value === (a.status || "new") ? "selected" : ""}>${s.label}</option>`).join("")}
        </select>
        <button class="btn btn--danger btn--sm" data-action="archive-app">ຍົກເລີກໃບສະໝັກ</button>
        `}
      </div>
    </div>
  `).join("");

  /* ກົດຮູບເພື່ອເບິ່ງຂະໜາດເຕັມ */
  listEl.querySelectorAll("[data-photo]").forEach(el => {
    el.addEventListener("click", () => openPhotoLightbox(el.dataset.photo));
  });

  listEl.querySelectorAll(".app-card").forEach(card => {
    const docId = card.dataset.docid;
    card.querySelectorAll("[data-cond]").forEach(btn => btn.addEventListener("click", async () => {
      const a = applications.find(x => x.docId === docId);
      if(!a) return;
      /* ກົດປຸ່ມທີ່ເລືອກຢູ່ແລ້ວ = ລ້າງ (ກັບໄປ "ຍັງບໍ່ໄດ້ໂທ") */
      const want = condKey(a) === btn.dataset.cond ? "pending" : btn.dataset.cond;
      const update = want === "pending"
        ? { conditionsAccepted: deleteField(), conditionsCheckedBy: deleteField(), conditionsCheckedAt: deleteField() }
        : { conditionsAccepted: want === "yes",
            conditionsCheckedBy: auth.currentUser?.email || "",
            conditionsCheckedAt: serverTimestamp() };
      card.querySelectorAll("[data-cond]").forEach(b => { b.disabled = true; });
      try {
        await updateDoc(doc(db, APPLICATIONS_COLLECTION, docId), update);
        if(want === "pending"){
          delete a.conditionsAccepted; delete a.conditionsCheckedBy; delete a.conditionsCheckedAt;
        } else {
          a.conditionsAccepted = want === "yes";
          a.conditionsCheckedBy = update.conditionsCheckedBy;
          a.conditionsCheckedAt = { toDate: () => new Date() };   // ສະແດງທັນທີ ກ່ອນໂຫຼດໃໝ່
        }
        logAction("app_condition", `${a.name || ""}: ${COND_LABEL[want]}`,
          { targetType: "application", targetId: docId, targetLabel: a.name || "" });
        setStatus($("apps-status"), `${a.name || ""}: ${COND_LABEL[want]}`, "ok");
        renderAppFilterOptions();
        renderApplications();
        renderQueueBoard();
      } catch (err){
        console.error(err);
        setStatus($("apps-status"), "ບັນທຶກເງື່ອນໄຂບໍ່ສຳເລັດ: " + err.message, "err");
        card.querySelectorAll("[data-cond]").forEach(b => { b.disabled = false; });
      }
    }));
    card.querySelector(".app-status-select")?.addEventListener("change", async e => {
      try {
        await updateDoc(doc(db, APPLICATIONS_COLLECTION, docId), { status: e.target.value });
        setStatus($("apps-status"), "ອັບເດດສະຖານະຮຽບຮ້ອຍ", "ok");
        const a = applications.find(x => x.docId === docId);
        const lbl = v => STATUS_OPTIONS.find(o => o.value === v)?.label || v || "ໃໝ່";
        logAction("app_status", `${a?.name || ""}: ${lbl(a?.status || "new")} → ${lbl(e.target.value)}`,
          { targetType: "application", targetId: docId, targetLabel: a?.name || "",
            details: { from: a?.status || "new", to: e.target.value } });
        if(a) a.status = e.target.value;
        renderAppFilterOptions();
        renderApplications();
      } catch (err){
        console.error(err);
        setStatus($("apps-status"), "ອັບເດດບໍ່ສຳເລັດ: " + err.message, "err");
      }
    });
    card.querySelector('[data-action="archive-app"]')?.addEventListener("click", () => archiveApplication(docId));
    card.querySelector('[data-action="restore-app"]')?.addEventListener("click", () => restoreApplication(docId));
  });
}

/* ==========================================================================
   ຍົກເລີກໃບສະໝັກ (ບໍ່ລຶບຈິງ) — ຍ້າຍໄປໝວດ "ຍົກເລີກແລ້ວ" ເປີດເບິ່ງຍ້ອນຫຼັງ / ກູ້ຄືນໄດ້
   ຂໍ້ມູນ, ໄຟລ໌ແນບ ແລະ ຄະແນນສຳພາດ ຍັງຢູ່ຄົບ — ໜ້າຜູ້ສຳພາດຈະບໍ່ສະແດງໃບນີ້
   ========================================================================== */
async function archiveApplication(docId){
  const a = applications.find(x => x.docId === docId);
  if(!a) return;
  /* ປ໊ອບອັບຂອງລະບົບ (SweetAlert2) — ບັງຄັບໃສ່ເຫດຜົນ */
  const res = await Swal.fire({
    icon: "warning",
    title: "ຍົກເລີກໃບສະໝັກ?",
    html: `<div style="text-align:left;line-height:1.7">
        <b>${escapeHtml(a.name || "")}</b><br>
        <span style="color:#64748b">${escapeHtml(a.position || "-")} · ${escapeHtml(appBranchLabel(a))}</span>
        <p style="margin:12px 0 0;font-size:.92em;color:#475569">
          ໃບສະໝັກຈະຖືກຍ້າຍໄປໝວດ <b>"ຍົກເລີກແລ້ວ"</b> — ບໍ່ໄດ້ລຶບ ກູ້ຄືນໄດ້ພາຍຫຼັງ
          ${queueNo(a) !== null ? `<br>ແລະ ຈະຖືກເອົາອອກຈາກ <b>ຄິວສຳພາດ (ຄິວທີ ${queueNo(a)})</b>` : ""}
        </p></div>`,
    input: "textarea",
    inputLabel: "ເຫດຜົນທີ່ຍົກເລີກ *",
    inputPlaceholder: "ເຊັ່ນ ຜູ້ສະໝັກຖອນຕົວ, ຮັບເງື່ອນໄຂບໍ່ໄດ້, ສະໝັກຊ້ຳ...",
    inputAttributes: { maxlength: "300" },
    inputValidator: v => (!v || !v.trim()) ? "ກະລຸນາໃສ່ເຫດຜົນກ່ອນ" : undefined,
    showCancelButton: true,
    confirmButtonText: "ຍົກເລີກໃບສະໝັກ",
    cancelButtonText: "ປິດ",
    confirmButtonColor: "#dc2626",
    cancelButtonColor: "#94a3b8",
    reverseButtons: true,
    focusCancel: false
  });
  if(!res.isConfirmed) return;
  const reason = res.value;
  try {
    await updateDoc(doc(db, APPLICATIONS_COLLECTION, docId), {
      archived: true,
      archivedAt: serverTimestamp(),
      archivedBy: auth.currentUser?.email || "",
      archiveReason: reason.trim(),
      interviewOrder: deleteField(),
      interviewSession: deleteField(),
      interviewTime: deleteField(),
      interviewTimeManual: deleteField(),
      interviewDate: deleteField(),
      interviewMode: deleteField()
    });
    const wasQueued = queueNo(a) !== null;
    const archivedDay = wasQueued ? dayOf(a) : "";
    logAction("app_archive", `ຍົກເລີກໃບສະໝັກຂອງ ${a.name || ""} — ເຫດຜົນ: ${reason.trim()}`,
      { targetType: "application", targetId: docId, targetLabel: a.name || "",
        details: { reason: reason.trim(), position: a.position || "" } });
    Object.assign(a, { archived: true, archivedAt: { toDate: () => new Date() },
      archivedBy: auth.currentUser?.email || "", archiveReason: reason.trim() });
    delete a.interviewOrder; delete a.interviewSession; delete a.interviewTime; delete a.interviewTimeManual; delete a.interviewDate;
    setStatus($("apps-status"), `ຍົກເລີກໃບສະໝັກຂອງ ${a.name || ""} ແລ້ວ — ເບິ່ງໄດ້ໃນໝວດ "ຍົກເລີກແລ້ວ"`, "ok");
    Swal.fire({ icon: "success", title: "ຍົກເລີກໃບສະໝັກແລ້ວ", text: "ເບິ່ງໄດ້ໃນໝວດ \"ຍົກເລີກແລ້ວ\"",
      toast: true, position: "top-end", showConfirmButton: false, timer: 2500 });
    /* ຈັດເລກຄິວໃໝ່ໃຫ້ຕໍ່ເນື່ອງ (ບໍ່ໃຫ້ມີຊ່ອງວ່າງ) */
    if(wasQueued){
      const rest = activeApps().filter(x => queueNo(x) !== null && dayOf(x) === archivedDay).sort(byQueue);
      await saveQueue({
        am: rest.filter(x => appSession(x) === "am").map(x => x.docId),
        pm: rest.filter(x => appSession(x) === "pm").map(x => x.docId)
      }, { silent: true, day: archivedDay });
    }
    renderAppFilterOptions();
    renderApplications();
    renderQueueBoard();
  } catch (err){
    console.error(err);
    setStatus($("apps-status"), "ຍົກເລີກບໍ່ສຳເລັດ: " + err.message, "err");
  }
}

async function restoreApplication(docId){
  const a = applications.find(x => x.docId === docId);
  if(!a) return;
  const res = await Swal.fire({
    icon: "question",
    title: "ກູ້ຄືນໃບສະໝັກ?",
    html: `<b>${escapeHtml(a.name || "")}</b> ຈະກັບໄປເປັນໃບສະໝັກປັດຈຸບັນ`,
    showCancelButton: true,
    confirmButtonText: "↩ ກູ້ຄືນ",
    cancelButtonText: "ປິດ",
    confirmButtonColor: "#4f46e5",
    cancelButtonColor: "#94a3b8",
    reverseButtons: true
  });
  if(!res.isConfirmed) return;
  try {
    await updateDoc(doc(db, APPLICATIONS_COLLECTION, docId), {
      archived: deleteField(), archivedAt: deleteField(),
      archivedBy: deleteField(), archiveReason: deleteField()
    });
    delete a.archived; delete a.archivedAt; delete a.archivedBy; delete a.archiveReason;
    logAction("app_restore", `ກູ້ຄືນໃບສະໝັກຂອງ ${a.name || ""}`,
      { targetType: "application", targetId: docId, targetLabel: a.name || "" });
    setStatus($("apps-status"), `ກູ້ຄືນໃບສະໝັກຂອງ ${a.name || ""} ແລ້ວ`, "ok");
    renderAppFilterOptions();
    renderApplications();
    renderQueueBoard();
  } catch (err){
    console.error(err);
    setStatus($("apps-status"), "ກູ້ຄືນບໍ່ສຳເລັດ: " + err.message, "err");
  }
}

$("reload-apps-btn").addEventListener("click", loadApplications);

/* ---------- ຕົວກອງໃບສະໝັກ ---------- */
$("filter-branch").addEventListener("change", e => { appFilters.branch = e.target.value; renderApplications(); });
$("filter-dept").addEventListener("change",   e => { appFilters.dept   = e.target.value; renderApplications(); });
$("filter-status").addEventListener("change", e => { appFilters.status = e.target.value; renderApplications(); });
$("filter-cond").addEventListener("change",   e => { appFilters.cond   = e.target.value; renderApplications(); });

/* ສະຫຼັບ ໃບສະໝັກປັດຈຸບັນ / ຍົກເລີກແລ້ວ */
document.querySelectorAll("[data-app-view]").forEach(btn => btn.addEventListener("click", () => {
  appFilters.view = btn.dataset.appView;
  document.querySelectorAll("[data-app-view]").forEach(b => b.classList.toggle("is-active", b === btn));
  renderAppFilterOptions();
  renderApplications();
}));
$("filter-search").addEventListener("input",  e => { appFilters.q      = e.target.value; renderApplications(); });
$("sort-apps").addEventListener("change",     e => { appFilters.sort   = e.target.value; renderApplications(); });
$("apps-page-size").addEventListener("change", e => {
  appPaging.size = Number(e.target.value) || 10;
  appPaging.page = 1;
  renderApplications();
});
$("apps-pager").addEventListener("click", e => {
  const b = e.target.closest("[data-app-page]");
  if(!b || b.disabled) return;
  appPaging.page = Number(b.dataset.appPage) || 1;
  renderApplications();
  $("apps-filter-summary").scrollIntoView({ behavior: "smooth", block: "start" });
});
/* ==========================================================================
   ລຳດັບສຳພາດ — ລາກວາງເພື່ອຈັດຄິວ (SortableJS)
   ບັນທຶກເປັນ applications/{id}.interviewOrder = 1, 2, 3 ... (ບໍ່ມີຊ່ອງວ່າງ ບໍ່ຊ້ຳ)
   ໜ້າຜູ້ສຳພາດຟັງ onSnapshot ຈຶ່ງອັບເດດເອງທັນທີ
   ========================================================================== */
const queueFilters = { branch: "", dept: "", status: "", q: "" };
let queueSortables = [];

/* ສະຖານະທີ່ຖືວ່າ "ສຳພາດແລ້ວ" (ຜ່ານຄິວໄປແລ້ວ) */
const QUEUE_DONE = new Set(["interviewed", "accepted", "rejected"]);
const isQueueDone = a => QUEUE_DONE.has(a.status);

/* ---------- ຄິວແຍກຕາມວັນ + ພາກເຊົ້າ / ພາກບ່າຍ ----------
   applications/{id}:
     interviewDate       = "YYYY-MM-DD" (ວັນສຳພາດ)
     interviewOrder      = ລຳດັບໃນວັນນັ້ນ 1..n (ເຊົ້າກ່ອນ ແລ້ວຈຶ່ງບ່າຍ)
     interviewSession    = "am" | "pm"
     interviewTime       = "HH:MM" (ຄຳນວນອັດຕະໂນມັດ ຫຼື ກຳນົດເອງ)
     interviewTimeManual = true ຖ້າ admin ກຳນົດເວລາເອງ → ຄົນຖັດໄປນັບຕໍ່ຈາກເວລານັ້ນ
   settings/interviewQueue:
     amStart / pmStart / slotMinutes = ຄ່າເລີ່ມຕົ້ນ
     days = { "YYYY-MM-DD": { amStart, pmStart, slotMinutes } }  (ຕັ້ງແຍກແຕ່ລະວັນ) */
const QUEUE_SETTINGS_DEFAULT = { amStart: "08:30", pmStart: "13:30", slotMinutes: 20 };
let queueSettings = { ...QUEUE_SETTINGS_DEFAULT, days: {} };
let queueSettingsLoaded = false;
let applicationsLoaded = false;
let queueSyncPending = false;
let queueDay = "";            // ວັນທີ່ກຳລັງຈັດຄິວ
const SESSION_LABEL = { am: "🌅 ພາກເຊົ້າ", pm: "🌇 ພາກບ່າຍ" };

const todayKey = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const isDayKey = k => /^\d{4}-\d{2}-\d{2}$/.test(k || "");
/* ວັນທີແບບລາວ: ວັນ DD/MM/YYYY (browser ສ່ວນຫຼາຍບໍ່ຮອງຮັບ locale lo-LA ຈຶ່ງຂຽນເອງ) */
const LAO_WEEKDAYS = ["ອາທິດ", "ຈັນ", "ອັງຄານ", "ພຸດ", "ພະຫັດ", "ສຸກ", "ເສົາ"];
const pad2 = n => String(n).padStart(2, "0");
const laoDate = dt => `${pad2(dt.getDate())}/${pad2(dt.getMonth() + 1)}/${dt.getFullYear()}`;
const laoTime = (dt, sec = false) => `${pad2(dt.getHours())}:${pad2(dt.getMinutes())}${sec ? ":" + pad2(dt.getSeconds()) : ""}`;
function dayLabel(k){
  if(!isDayKey(k)) return k || "-";
  const [y, m, d] = k.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  return `${LAO_WEEKDAYS[dt.getDay()]} ${laoDate(dt)}`;
}
const daySettings = day => ({
  amStart: queueSettings.amStart || QUEUE_SETTINGS_DEFAULT.amStart,
  pmStart: queueSettings.pmStart || QUEUE_SETTINGS_DEFAULT.pmStart,
  slotMinutes: queueSettings.slotMinutes || QUEUE_SETTINGS_DEFAULT.slotMinutes,
  ...(queueSettings.days?.[day] || {})
});

/* ລາຍການວັນທັງໝົດ: ວັນທີ່ຕັ້ງໄວ້ ∪ ວັນທີ່ມີຄົນຢູ່ໃນຄິວ */
function queueDays(){
  const set = new Set(Object.keys(queueSettings.days || {}).filter(isDayKey));
  let legacy = false;
  activeApps().forEach(a => {
    if(queueNo(a) === null) return;
    if(isDayKey(a.interviewDate)) set.add(a.interviewDate); else legacy = true;
  });
  /* ຄິວເກົ່າ (ກ່ອນມີວັນ) ແລະ ຍັງບໍ່ມີວັນໃດເລີຍ → ຖືວ່າເປັນມື້ນີ້ */
  if(legacy && !set.size) set.add(todayKey());
  return [...set].sort();
}
/* ວັນຂອງ 1 ຄົນ — ຂໍ້ມູນເກົ່າທີ່ຍັງບໍ່ມີວັນ ຈະຖືວ່າຢູ່ວັນທຳອິດ */
function dayOf(a){
  if(isDayKey(a.interviewDate)) return a.interviewDate;
  return queueDays()[0] || queueDay || todayKey();
}

async function loadQueueSettings(){
  try {
    const snap = await getDoc(doc(db, SETTINGS_COLLECTION, "interviewQueue"));
    if(snap.exists()) queueSettings = { ...QUEUE_SETTINGS_DEFAULT, days: {}, ...snap.data() };
  } catch (err){ console.warn("ໂຫຼດການຕັ້ງຄ່າເວລາຄິວບໍ່ໄດ້:", err); }
  queueSettingsLoaded = true;
  renderQueueBoard();
}

const appSession = a => a.interviewSession === "pm" ? "pm" : "am";
const toMin = t => { const m = /^(\d{1,2}):(\d{2})$/.exec(t || ""); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
const toHHMM = n => `${String(Math.floor(n / 60) % 24).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`;

/* ຄຳນວນເວລາຂອງແຕ່ລະຄົນ: ເລີ່ມຈາກເວລາເລີ່ມຂອງພາກ ຄົນລະ N ນາທີ
   ຄົນທີ່ກຳນົດເວລາເອງ ໃຊ້ເວລານັ້ນ ແລ້ວຄົນຖັດໄປນັບຕໍ່ຈາກນັ້ນ */
function computeTimes(ids, startHHMM, manualMap, slotMinutes){
  const slot = Math.max(5, Number(slotMinutes) || 20);
  let t = toMin(startHHMM) ?? 510;
  return ids.map(id => {
    const m = toMin(manualMap.get(id));
    if(m !== null) t = m;
    const r = toHHMM(t);
    t += slot;
    return r;
  });
}
const manualTimeMap = () => new Map(activeApps()
  .filter(a => a.interviewTimeManual && a.interviewTime).map(a => [a.docId, a.interviewTime]));

function queueItemHtml(a, no, isCurrent = false, time = ""){
  const inQueue = no !== null;
  const done = isQueueDone(a);
  const statusLabel = STATUS_OPTIONS.find(s => s.value === a.status)?.label || a.status || "ໃໝ່";
  const manual = !!a.interviewTimeManual;
  return `
    <li class="queue-item ${inQueue ? "queue-item--queued" : ""} ${inQueue && done ? "is-done" : ""} ${isCurrent ? "is-current" : ""}" data-docid="${escapeHtml(a.docId)}">
      <span class="queue-handle" aria-hidden="true">⋮⋮</span>
      ${inQueue ? `<span class="queue-no">${done ? "✓" : no}</span>` : ""}
      <div class="queue-info">
        <b>${escapeHtml(a.name || "-")}${isCurrent ? ` <em class="queue-now-tag">ກຳລັງສຳພາດ</em>` : ""}</b>
        ${inQueue
          ? `<span>${escapeHtml(appBranchLabel(a))}</span>`
          : `<span>${escapeHtml(a.position || "-")} · ${escapeHtml(appBranchLabel(a))}</span>`}
        <div class="queue-meta">
          ${inQueue ? `<button type="button" class="queue-mode ${a.interviewMode === "online" ? "is-online" : ""}" data-queue-act="mode"
                  title="ກົດເພື່ອສະຫຼັບ ສຳພາດ Online / ຕົວຈິງ">${a.interviewMode === "online" ? "💻 Online" : "🏢 ຕົວຈິງ"}</button>` : ""}
          ${inQueue ? `<button type="button" class="queue-time ${manual ? "is-manual" : ""}" data-queue-act="time"
                  title="${manual ? "ເວລາກຳນົດເອງ — ກົດເພື່ອແກ້ໄຂ" : "ເວລາອັດຕະໂນມັດ — ກົດເພື່ອກຳນົດເອງ"}">🕘 ${escapeHtml(time)}${manual ? " ✎" : ""}</button>` : ""}
          <span class="app-status app-status--${escapeHtml(a.status || "new")}">${escapeHtml(statusLabel)}</span>
          ${condBadgeHtml(a)}
          ${inQueue ? `<button type="button" class="queue-done-btn ${done ? "is-on" : ""}" data-queue-act="done"
                  title="${done ? "ກົດເພື່ອຍົກເລີກ (ກັບໄປສະຖານະເດີມ)" : "ໝາຍວ່າສຳພາດຄົນນີ້ແລ້ວ"}">${done ? "✓ ສຳພາດແລ້ວ" : "ສຳພາດແລ້ວ"}</button>` : ""}
        </div>
      </div>
      <button type="button" class="queue-act ${inQueue ? "queue-act--remove" : ""}"
              data-queue-act="${inQueue ? "remove" : "add"}"
              title="${inQueue ? "ເອົາອອກຈາກຄິວ" : "ເພີ່ມທ້າຍພາກເຊົ້າ ຂອງວັນທີ່ເລືອກ"}">${inQueue ? "✕" : "+"}</button>
    </li>`;
}

/* ຄົນໃນຄິວຂອງ 1 ວັນ ແຍກເຊົ້າ/ບ່າຍ ພ້ອມເວລາ */
function dayQueue(day){
  const s = daySettings(day);
  const queued = activeApps().filter(a => queueNo(a) !== null && dayOf(a) === day).sort(byQueue);
  const am = queued.filter(a => appSession(a) === "am");
  const pm = queued.filter(a => appSession(a) === "pm");
  const manual = manualTimeMap();
  return {
    am, pm, s,
    amTimes: computeTimes(am.map(a => a.docId), s.amStart, manual, s.slotMinutes),
    pmTimes: computeTimes(pm.map(a => a.docId), s.pmStart, manual, s.slotMinutes)
  };
}

function renderQueueDayTabs(days){
  const queuedAll = activeApps().filter(a => queueNo(a) !== null);
  $("queue-day-tabs").innerHTML = days.length ? days.map(d => {
    const n = queuedAll.filter(a => dayOf(a) === d).length;
    const active = d === queueDay;
    return `<span class="queue-day-tab ${active ? "is-active" : ""} ${d === todayKey() ? "is-today" : ""}">
      <button type="button" data-queue-day="${d}" role="tab" aria-selected="${active}">
        ${escapeHtml(dayLabel(d))}${d === todayKey() ? " (ມື້ນີ້)" : ""} <small>${n} ຄົນ</small></button>
      ${active ? `<button type="button" class="queue-day-del" data-queue-day-del="${d}" title="ລຶບວັນນີ້">✕</button>` : ""}
    </span>`;
  }).join("") : `<span class="queue-day-empty">ຍັງບໍ່ມີວັນສຳພາດ — ກົດ "+ ເພີ່ມວັນສຳພາດ"</span>`;
}

function renderQueueBoard(){
  const days = queueDays();
  if(!days.includes(queueDay)){
    queueDay = days.includes(todayKey()) ? todayKey()
      : (days.find(d => d >= todayKey()) || days[days.length - 1] || "");
  }
  renderQueueDayTabs(days);
  const hasDay = !!queueDay;
  document.querySelectorAll(".queue-session, .queue-slot-setting").forEach(el => { el.hidden = !hasDay; });

  const { am, pm, s, amTimes, pmTimes } = hasDay ? dayQueue(queueDay)
    : { am: [], pm: [], s: daySettings(""), amTimes: [], pmTimes: [] };
  $("queue-am-start").value = s.amStart;
  $("queue-pm-start").value = s.pmStart;
  $("queue-slot").value = s.slotMinutes;
  const currentId = [...am, ...pm].find(a => !isQueueDone(a))?.docId;

  /* ຂໍ້ມູນເກົ່າ (ກ່ອນມີວັນ/ພາກ/ເວລາ) ຫຼື ເວລາບໍ່ກົງກັບທີ່ຄຳນວນ → ບັນທຶກໃຫ້ເອງ 1 ເທື່ອ */
  if(hasDay && queueSettingsLoaded && applicationsLoaded && !queueSyncPending){
    const stale = am.some((a, i) => a.interviewSession !== "am" || a.interviewTime !== amTimes[i] || a.interviewDate !== queueDay || queueNo(a) !== i + 1)
               || pm.some((a, i) => a.interviewSession !== "pm" || a.interviewTime !== pmTimes[i] || a.interviewDate !== queueDay || queueNo(a) !== am.length + i + 1);
    if(stale){
      queueSyncPending = true;
      const day = queueDay;
      setTimeout(() => saveQueue({ am: am.map(a => a.docId), pm: pm.map(a => a.docId) }, { silent: true, day })
        .finally(() => { queueSyncPending = false; }), 0);
    }
  }

  $("queue-list-am").innerHTML = am.map((a, i) => queueItemHtml(a, i + 1, a.docId === currentId, amTimes[i])).join("");
  $("queue-list-pm").innerHTML = pm.map((a, i) => queueItemHtml(a, am.length + i + 1, a.docId === currentId, pmTimes[i])).join("");
  $("queue-empty-am").hidden = am.length > 0;
  $("queue-empty-pm").hidden = pm.length > 0;
  const slot = Math.max(5, Number(s.slotMinutes) || 20);
  const endOf = times => times.length ? ` · ${times[0]}–${toHHMM(toMin(times[times.length - 1]) + slot)}` : "";
  $("queue-am-count").textContent = `${am.length} ຄົນ${endOf(amTimes)}`;
  $("queue-pm-count").textContent = `${pm.length} ຄົນ${endOf(pmTimes)}`;

  const q = queueFilters.q.trim().toLowerCase();
  const poolAll = activeApps().filter(a => queueNo(a) === null);
  const pool = poolAll.filter(a => {
    if(queueFilters.branch && appBranchKey(a) !== queueFilters.branch) return false;
    if(queueFilters.dept && (a.department || "") !== queueFilters.dept) return false;
    if(queueFilters.status && (a.status || "new") !== queueFilters.status) return false;
    if(q){
      const hay = [a.name, a.position, a.department, a.branch, a.phone].filter(Boolean).join(" ").toLowerCase();
      if(!hay.includes(q)) return false;
    }
    return true;
  });
  $("queue-pool").innerHTML = pool.map(a => queueItemHtml(a, null)).join("");
  const totalQueued = activeApps().filter(a => queueNo(a) !== null).length;
  $("queue-main-count").textContent = hasDay
    ? `${dayLabel(queueDay, true)} · ${am.length + pm.length} ຄົນ` : "0 ຄົນ";
  $("queue-pool-count").textContent = pool.length === poolAll.length
    ? `${poolAll.length} ຄົນ` : `${pool.length} / ${poolAll.length} ຄົນ`;
  $("queue-count").textContent = totalQueued ? `(${totalQueued})` : "";

  /* ຕົວກອງຂອງຝັ່ງ "ຍັງບໍ່ໄດ້ຈັດຄິວ" */
  const branchKeys = [...new Set(applications.map(appBranchKey))];
  $("queue-filter-branch").innerHTML = `<option value="">ທຸກສາຂາ</option>` +
    branchKeys.map(k => `<option value="${escapeHtml(k)}">${escapeHtml(k === NO_BRANCH ? "ບໍ່ໄດ້ລະບຸສາຂາ" : k)}</option>`).join("");
  $("queue-filter-branch").value = queueFilters.branch;
  /* ພະແນກ — ນັບຈຳນວນສະເພາະຄົນທີ່ຍັງບໍ່ໄດ້ຈັດຄິວ */
  const deptCounts = new Map();
  poolAll.forEach(a => { const d = a.department || ""; if(d) deptCounts.set(d, (deptCounts.get(d) || 0) + 1); });
  $("queue-filter-dept").innerHTML = `<option value="">ທຸກພະແນກ</option>` +
    [...deptCounts.entries()].sort((x, y) => x[0].localeCompare(y[0]))
      .map(([d, n]) => `<option value="${escapeHtml(d)}">${escapeHtml(d)} (${n})</option>`).join("");
  if(queueFilters.dept && !deptCounts.has(queueFilters.dept)){
    $("queue-filter-dept").insertAdjacentHTML("beforeend",
      `<option value="${escapeHtml(queueFilters.dept)}">${escapeHtml(queueFilters.dept)} (0)</option>`);
  }
  $("queue-filter-dept").value = queueFilters.dept;
  $("queue-filter-status").innerHTML = `<option value="">ທຸກສະຖານະ</option>` +
    STATUS_OPTIONS.map(o => `<option value="${o.value}">${o.label}</option>`).join("");
  $("queue-filter-status").value = queueFilters.status;

  initQueueSortables();
}

/* ລາກລະຫວ່າງ 2 ລາຍການ ຈະເກີດ onSort 2 ເທື່ອ → ລວມເປັນການບັນທຶກເທື່ອດຽວ */
let queueSaveTimer = null;
function scheduleQueueSave(){
  clearTimeout(queueSaveTimer);
  queueSaveTimer = setTimeout(() => saveQueue(currentQueueState()), 0);
}

function initQueueSortables(){
  if(queueSortables.length) return;
  if(typeof Sortable === "undefined"){
    setStatus($("queue-status"), "ໂຫຼດຕົວລາກວາງ (SortableJS) ບໍ່ໄດ້ — ໃຊ້ປຸ່ມ + / ✕ ແທນໄດ້", "err");
    return;
  }
  const common = {
    group: "interview-queue",
    animation: 160,
    filter: ".queue-act, .queue-done-btn, .queue-time, .queue-mode",
    preventOnFilter: false,
    ghostClass: "queue-ghost",
    chosenClass: "queue-chosen"
  };
  queueSortables = [
    Sortable.create($("queue-list-am"), { ...common, onSort: scheduleQueueSave }),
    Sortable.create($("queue-list-pm"), { ...common, onSort: scheduleQueueSave }),
    /* ຝັ່ງ pool: ບໍ່ຕ້ອງຈັດລຳດັບ */
    Sortable.create($("queue-pool"), { ...common, sort: false })
  ];
}

const idsIn = el => [...el.querySelectorAll(".queue-item")].map(li => li.dataset.docid).filter(Boolean);
const currentQueueState = () => ({ am: idsIn($("queue-list-am")), pm: idsIn($("queue-list-pm")) });

/* ບັນທຶກຄິວຂອງ 1 ວັນ: ລຳດັບ + ພາກ + ເວລາ + ວັນ — ຂຽນສະເພາະເອກະສານທີ່ປ່ຽນແທ້ ດ້ວຍ writeBatch
   ຄົນໃນວັນນັ້ນທີ່ບໍ່ຢູ່ໃນ state ຈະຖືກຖອນອອກຈາກຄິວ (ວັນອື່ນບໍ່ກະທົບ) */
async function saveQueue(state, { silent = false, day = queueDay } = {}){
  if(!isDayKey(day)){
    setStatus($("queue-status"), "ກະລຸນາເພີ່ມວັນສຳພາດກ່ອນ ແລ້ວຈຶ່ງຈັດຄິວ", "err");
    renderQueueBoard();
    return;
  }
  const s = daySettings(day);
  const manual = manualTimeMap();
  const amTimes = computeTimes(state.am, s.amStart, manual, s.slotMinutes);
  const pmTimes = computeTimes(state.pm, s.pmStart, manual, s.slotMinutes);
  const want = new Map();
  state.am.forEach((id, i) => want.set(id, { order: i + 1, session: "am", time: amTimes[i] }));
  state.pm.forEach((id, i) => want.set(id, { order: state.am.length + i + 1, session: "pm", time: pmTimes[i] }));

  let orderChanged = false;
  const changes = activeApps()
    .filter(a => want.has(a.docId) || (queueNo(a) !== null && dayOf(a) === day))
    .map(a => ({ a, next: want.get(a.docId) || null }))
    .filter(({ a, next }) => {
      if(!next){ orderChanged = true; return true; }
      if(queueNo(a) !== next.order || appSession(a) !== next.session || dayOf(a) !== day || queueNo(a) === null) orderChanged = true;
      return queueNo(a) !== next.order || a.interviewSession !== next.session
          || a.interviewTime !== next.time || a.interviewDate !== day;
    });
  if(!changes.length){ renderQueueBoard(); return; }

  queueSortables.forEach(x => x.option("disabled", true));
  setStatus($("queue-status"), "ກຳລັງບັນທຶກຄິວ...");
  try {
    for(let i = 0; i < changes.length; i += 400){
      const batch = writeBatch(db);
      changes.slice(i, i + 400).forEach(({ a, next }) => {
        batch.update(doc(db, APPLICATIONS_COLLECTION, a.docId), next
          ? { interviewOrder: next.order, interviewSession: next.session, interviewTime: next.time, interviewDate: day }
          : { interviewOrder: deleteField(), interviewSession: deleteField(), interviewDate: deleteField(),
              interviewTime: deleteField(), interviewTimeManual: deleteField(), interviewMode: deleteField() });
      });
      await batch.commit();
    }
    changes.forEach(({ a, next }) => {
      if(next){ a.interviewOrder = next.order; a.interviewSession = next.session; a.interviewTime = next.time; a.interviewDate = day; }
      else { delete a.interviewOrder; delete a.interviewSession; delete a.interviewTime; delete a.interviewTimeManual; delete a.interviewDate; delete a.interviewMode; }
    });
    if(orderChanged && !silent){
      const nameOf = id => applications.find(x => x.docId === id)?.name || id;
      const fmtList = (ids, times) => ids.slice(0, 12).map((id, i) => `${times[i]} ${nameOf(id)}`).join(", ") + (ids.length > 12 ? " ..." : "");
      logAction("queue_update",
        `ຈັດຄິວວັນ ${dayLabel(day, true)} — ເຊົ້າ ${state.am.length} ຄົນ: ${fmtList(state.am, amTimes) || "-"} | ບ່າຍ ${state.pm.length} ຄົນ: ${fmtList(state.pm, pmTimes) || "-"}`,
        { targetType: "queue", targetId: day, details: {
            day,
            am: state.am.map((id, i) => `${amTimes[i]} ${nameOf(id)}`).slice(0, 100),
            pm: state.pm.map((id, i) => `${pmTimes[i]} ${nameOf(id)}`).slice(0, 100) } });
    }
    setStatus($("queue-status"),
      `ບັນທຶກຄິວວັນ ${dayLabel(day)} ແລ້ວ (ເຊົ້າ ${state.am.length} · ບ່າຍ ${state.pm.length} ຄົນ) — ໜ້າຜູ້ສຳພາດອັບເດດທັນທີ`, "ok");
  } catch (err){
    console.error(err);
    setStatus($("queue-status"), "ບັນທຶກຄິວບໍ່ສຳເລັດ: " + err.message, "err");
  } finally {
    queueSortables.forEach(x => x.option("disabled", false));
    renderQueueBoard();
    renderApplications();
  }
}

/* ---------- ວັນສຳພາດ: ເພີ່ມ / ສະຫຼັບ / ລຶບ ---------- */
$("queue-add-day").addEventListener("click", async () => {
  const res = await Swal.fire({
    title: "ເພີ່ມວັນສຳພາດ",
    input: "date",
    inputValue: todayKey(),
    inputValidator: v => !isDayKey(v) ? "ກະລຸນາເລືອກວັນທີ"
      : (queueDays().includes(v) ? "ມີວັນນີ້ຢູ່ແລ້ວ" : undefined),
    showCancelButton: true,
    confirmButtonText: "ເພີ່ມ",
    cancelButtonText: "ປິດ",
    confirmButtonColor: "#4f46e5",
    cancelButtonColor: "#94a3b8"
  });
  if(!res.isConfirmed) return;
  const day = res.value;
  /* ວັນໃໝ່ ເລີ່ມຈາກເວລາຂອງວັນທີ່ກຳລັງເບິ່ງຢູ່ */
  const base = daySettings(queueDay);
  const conf = { amStart: base.amStart, pmStart: base.pmStart, slotMinutes: base.slotMinutes };
  try {
    await setDoc(doc(db, SETTINGS_COLLECTION, "interviewQueue"), { days: { [day]: conf } }, { merge: true });
    queueSettings.days = { ...(queueSettings.days || {}), [day]: conf };
    queueDay = day;
    logAction("queue_update", `ເພີ່ມວັນສຳພາດ ${dayLabel(day, true)}`, { targetType: "queue", targetId: day });
    setStatus($("queue-status"), `ເພີ່ມວັນ ${dayLabel(day, true)} ແລ້ວ — ລາກຊື່ມາໃສ່ຄິວໄດ້ເລີຍ`, "ok");
    renderQueueBoard();
  } catch (err){
    console.error(err);
    setStatus($("queue-status"), "ເພີ່ມວັນບໍ່ສຳເລັດ: " + err.message, "err");
  }
});

$("queue-day-tabs").addEventListener("click", async e => {
  const del = e.target.closest("[data-queue-day-del]");
  if(del){
    const day = del.dataset.queueDayDel;
    const people = activeApps().filter(a => queueNo(a) !== null && dayOf(a) === day);
    const res = await Swal.fire({
      icon: "warning",
      title: `ລຶບວັນ ${dayLabel(day, true)}?`,
      html: people.length
        ? `ມີ <b>${people.length} ຄົນ</b> ໃນຄິວວັນນີ້ — ຈະຖືກຍ້າຍກັບໄປ "ຍັງບໍ່ໄດ້ຈັດຄິວ"`
        : "ວັນນີ້ຍັງບໍ່ມີໃຜໃນຄິວ",
      showCancelButton: true,
      confirmButtonText: "ລຶບວັນນີ້",
      cancelButtonText: "ປິດ",
      confirmButtonColor: "#dc2626",
      cancelButtonColor: "#94a3b8",
      reverseButtons: true
    });
    if(!res.isConfirmed) return;
    try {
      if(people.length) await saveQueue({ am: [], pm: [] }, { silent: true, day });
      await updateDoc(doc(db, SETTINGS_COLLECTION, "interviewQueue"), new FieldPath("days", day), deleteField());
      if(queueSettings.days) delete queueSettings.days[day];
      logAction("queue_update", `ລຶບວັນສຳພາດ ${dayLabel(day, true)} (${people.length} ຄົນກັບໄປຍັງບໍ່ໄດ້ຈັດຄິວ)`,
        { targetType: "queue", targetId: day });
      queueDay = "";
      renderQueueBoard();
    } catch (err){
      console.error(err);
      setStatus($("queue-status"), "ລຶບວັນບໍ່ສຳເລັດ: " + err.message, "err");
    }
    return;
  }
  const btn = e.target.closest("[data-queue-day]");
  if(!btn) return;
  queueDay = btn.dataset.queueDay;
  renderQueueBoard();
});

/* ກຳນົດເວລາເອງ (ສຳລັບຄົນທີ່ເວລາບໍ່ຕາມຄິວປົກກະຕິ) */
async function editQueueTime(id){
  const a = applications.find(x => x.docId === id);
  if(!a) return;
  const res = await Swal.fire({
    title: "ກຳນົດເວລາສຳພາດ",
    html: `<b>${escapeHtml(a.name || "")}</b><br><span style="color:#64748b;font-size:.9em">
      ${escapeHtml(dayLabel(dayOf(a), true))} · ${SESSION_LABEL[appSession(a)]} · ຕອນນີ້ ${escapeHtml(a.interviewTime || "-")}${a.interviewTimeManual ? " (ກຳນົດເອງ)" : " (ອັດຕະໂນມັດ)"}<br>
      ຄົນຖັດໄປໃນພາກດຽວກັນຈະເລື່ອນເວລາຕໍ່ຈາກເວລານີ້</span>`,
    input: "time",
    inputValue: a.interviewTime || "",
    inputValidator: v => toMin(v) === null ? "ກະລຸນາເລືອກເວລາ" : undefined,
    showCancelButton: true,
    showDenyButton: !!a.interviewTimeManual,
    confirmButtonText: "ບັນທຶກເວລາ",
    denyButtonText: "ກັບໄປໃຊ້ເວລາອັດຕະໂນມັດ",
    cancelButtonText: "ປິດ",
    confirmButtonColor: "#4f46e5",
    denyButtonColor: "#64748b",
    cancelButtonColor: "#94a3b8"
  });
  if(!res.isConfirmed && !res.isDenied) return;
  const manualTime = res.isConfirmed ? res.value : null;
  try {
    await updateDoc(doc(db, APPLICATIONS_COLLECTION, id), manualTime
      ? { interviewTimeManual: true, interviewTime: manualTime }
      : { interviewTimeManual: deleteField() });
    if(manualTime){ a.interviewTimeManual = true; a.interviewTime = manualTime; }
    else delete a.interviewTimeManual;
    logAction("queue_update", manualTime
        ? `ກຳນົດເວລາສຳພາດຂອງ ${a.name || ""} ເປັນ ${manualTime} (${dayLabel(dayOf(a), true)})`
        : `ໃຫ້ ${a.name || ""} ກັບໄປໃຊ້ເວລາອັດຕະໂນມັດ`,
      { targetType: "application", targetId: id, targetLabel: a.name || "" });
    await saveQueue(currentQueueState(), { silent: true });   // ຄຳນວນເວລາຄົນຖັດໄປໃໝ່
  } catch (err){
    console.error(err);
    setStatus($("queue-status"), "ບັນທຶກເວລາບໍ່ສຳເລັດ: " + err.message, "err");
  }
}

/* ປ່ຽນເວລາເລີ່ມ / ນາທີຕໍ່ຄົນ ຂອງວັນທີ່ເລືອກ → ບັນທຶກ ແລ້ວຄຳນວນເວລາທຸກຄົນໃນວັນນັ້ນໃໝ່ */
async function saveQueueSettings(){
  if(!isDayKey(queueDay)) return;
  const cur = daySettings(queueDay);
  const amStart = $("queue-am-start").value || cur.amStart;
  const pmStart = $("queue-pm-start").value || cur.pmStart;
  const slotMinutes = Math.min(240, Math.max(5, Math.round(Number($("queue-slot").value) || 20)));
  $("queue-slot").value = slotMinutes;
  if(amStart === cur.amStart && pmStart === cur.pmStart && slotMinutes === Number(cur.slotMinutes)) return;
  const conf = { amStart, pmStart, slotMinutes };
  const day = queueDay;
  try {
    await setDoc(doc(db, SETTINGS_COLLECTION, "interviewQueue"), { days: { [day]: conf } }, { merge: true });
    queueSettings.days = { ...(queueSettings.days || {}), [day]: conf };
    logAction("queue_update", `ຕັ້ງເວລາຄິວວັນ ${dayLabel(day, true)}: ເຊົ້າເລີ່ມ ${amStart} · ບ່າຍເລີ່ມ ${pmStart} · ຄົນລະ ${slotMinutes} ນາທີ`,
      { targetType: "settings", targetId: "interviewQueue" });
    await saveQueue(currentQueueState(), { silent: true, day });
  } catch (err){
    console.error(err);
    setStatus($("queue-status"), "ບັນທຶກການຕັ້ງເວລາບໍ່ສຳເລັດ: " + err.message, "err");
  }
}
["queue-am-start", "queue-pm-start", "queue-slot"].forEach(id =>
  $(id).addEventListener("change", saveQueueSettings));

/* ປຸ່ມ + (ເພີ່ມທ້າຍພາກເຊົ້າ) / ✕ (ເອົາອອກ) / 🕘 (ກຳນົດເວລາ) / ສຳພາດແລ້ວ */
$("tab-queue").addEventListener("click", async e => {
  const btn = e.target.closest("[data-queue-act]");
  if(!btn) return;
  const id = btn.closest(".queue-item")?.dataset.docid;
  if(!id) return;
  const act = btn.dataset.queueAct;
  if(act === "done"){ toggleInterviewed(id, btn); return; }
  if(act === "time"){ editQueueTime(id); return; }
  if(act === "mode"){ toggleInterviewMode(id, btn); return; }
  /* ຢືນຢັນກ່ອນເອົາອອກຈາກຄິວ (ກັນກົດຜິດ) */
  if(act === "remove"){
    const a = applications.find(x => x.docId === id);
    const res = await Swal.fire({
      icon: "warning",
      title: "ເອົາອອກຈາກຄິວ?",
      html: `<b>${escapeHtml(a?.name || "")}</b><br><span style="color:#64748b;font-size:.9em">
        ${escapeHtml(dayLabel(a ? dayOf(a) : queueDay))} · ຄິວທີ ${queueNo(a) ?? "-"}${a?.interviewTime ? " · 🕘 " + escapeHtml(a.interviewTime) : ""}<br>
        ຈະກັບໄປຢູ່ "ຍັງບໍ່ໄດ້ຈັດຄິວ" ແລະ ຄົນຖັດໄປຈະເລື່ອນເວລາຂຶ້ນມາ</span>`,
      showCancelButton: true,
      confirmButtonText: "ເອົາອອກຈາກຄິວ",
      cancelButtonText: "ປິດ",
      confirmButtonColor: "#dc2626",
      cancelButtonColor: "#94a3b8",
      reverseButtons: true,
      focusCancel: true
    });
    if(!res.isConfirmed) return;
  }
  const st = currentQueueState();
  st.am = st.am.filter(x => x !== id);
  st.pm = st.pm.filter(x => x !== id);
  if(act === "add") st.am.push(id);
  saveQueue(st);
});

/* ສຳພາດ Online / ຕົວຈິງ — applications/{id}.interviewMode = "online" (ບໍ່ມີ = ຕົວຈິງ) */
async function toggleInterviewMode(id, btn){
  const a = applications.find(x => x.docId === id);
  if(!a) return;
  const toOnline = a.interviewMode !== "online";
  btn.disabled = true;
  try {
    await updateDoc(doc(db, APPLICATIONS_COLLECTION, id), { interviewMode: toOnline ? "online" : deleteField() });
    if(toOnline) a.interviewMode = "online"; else delete a.interviewMode;
    logAction("queue_update", `${a.name || ""}: ສຳພາດ${toOnline ? " Online" : "ຕົວຈິງ"}`,
      { targetType: "application", targetId: id, targetLabel: a.name || "" });
    setStatus($("queue-status"), `${a.name || ""} — ສຳພາດ${toOnline ? " Online" : "ຕົວຈິງ"}`, "ok");
    renderQueueBoard();
    renderApplications();
  } catch (err){
    console.error(err);
    setStatus($("queue-status"), "ບັນທຶກບໍ່ສຳເລັດ: " + err.message, "err");
    btn.disabled = false;
  }
}

/* ໝາຍ / ຍົກເລີກ "ສຳພາດແລ້ວ" — ຈື່ສະຖານະເດີມໄວ້ໃນ statusBeforeInterview ເພື່ອກັບຄືນໄດ້ */
async function toggleInterviewed(id, btn){
  const a = applications.find(x => x.docId === id);
  if(!a) return;
  const done = isQueueDone(a);
  const update = done
    ? { status: a.statusBeforeInterview || "reviewing", statusBeforeInterview: deleteField() }
    : { status: "interviewed", statusBeforeInterview: a.status || "new" };
  btn.disabled = true;
  try {
    await updateDoc(doc(db, APPLICATIONS_COLLECTION, id), update);
    logAction("queue_interviewed", done ? `ຍົກເລີກ "ສຳພາດແລ້ວ" ຂອງ ${a.name || ""}` : `ໝາຍ ${a.name || ""} ວ່າສຳພາດແລ້ວ`,
      { targetType: "application", targetId: id, targetLabel: a.name || "" });
    if(done){ a.status = update.status; delete a.statusBeforeInterview; }
    else { a.statusBeforeInterview = update.statusBeforeInterview; a.status = "interviewed"; }
    setStatus($("queue-status"),
      done ? `ຍົກເລີກ "ສຳພາດແລ້ວ" ຂອງ ${a.name || ""}` : `${a.name || ""} ສຳພາດແລ້ວ — ໜ້າຜູ້ສຳພາດຂ້າມໄປຄົນຖັດໄປໃຫ້ແລ້ວ`, "ok");
    renderQueueBoard();
    renderAppFilterOptions();
    renderApplications();
  } catch (err){
    console.error(err);
    setStatus($("queue-status"), "ປ່ຽນສະຖານະບໍ່ສຳເລັດ: " + err.message, "err");
    btn.disabled = false;
  }
}

/* ==========================================================================
   Export ຕາຕະລາງລຳດັບສຳພາດ → PDF (ຜ່ານກ່ອງພິມຂອງ browser → "Save as PDF")
   ໃຊ້ວິທີພິມ HTML ເພື່ອໃຫ້ຕົວໜັງສືລາວສະແດງຖືກຕ້ອງ
   ========================================================================== */
const PDF_FILE_NAME = "ຕາຕະລາງລຳດັບສຳພາດພະນັກງານ ສິນຊັບເມືອງເໜືອ";

async function exportQueuePdf(){
  const days = queueDays().filter(d => dayQueue(d).am.length + dayQueue(d).pm.length > 0);
  if(!days.length){
    Swal.fire({ icon: "info", title: "ຍັງບໍ່ມີຄິວສຳພາດ", text: "ຈັດຄິວກ່ອນ ແລ້ວຈຶ່ງ Export", confirmButtonColor: "#4f46e5" });
    return;
  }
  let pick = days;
  if(days.length > 1 && days.includes(queueDay)){
    const res = await Swal.fire({
      icon: "question",
      title: "Export ຕາຕະລາງສຳພາດ",
      html: `ມີຄິວ <b>${days.length} ວັນ</b>: ${days.map(d => escapeHtml(dayLabel(d))).join(", ")}`,
      showDenyButton: true,
      showCancelButton: true,
      confirmButtonText: `ທຸກວັນ (${days.length} ວັນ)`,
      denyButtonText: `ສະເພາະ ${dayLabel(queueDay)}`,
      cancelButtonText: "ປິດ",
      confirmButtonColor: "#4f46e5",
      denyButtonColor: "#7c3aed",
      cancelButtonColor: "#94a3b8"
    });
    if(res.isDismissed) return;
    if(res.isDenied) pick = [queueDay];
  }

  const now = new Date();
  const total = pick.reduce((n, d) => n + dayQueue(d).am.length + dayQueue(d).pm.length, 0);
  /* ເບີໂທເຕັມ (ເອກະສານໃຊ້ພາຍໃນ) ຈັດຮູບແບບໃຫ້ອ່ານງ່າຍ: 020 9174 8911 */
  const formatPhone = p => {
    let d = String(p || "").replace(/\D/g, "");
    if(!d) return "-";
    if(d.startsWith("856")) d = "0" + d.slice(3);
    else if(/^[23]0\d{8}$/.test(d)) d = "0" + d;   // ເບີມືຖືລາວທີ່ພິມບໍ່ມີ 0 ນຳໜ້າ (20xxxxxxxx)
    if(/^0[23]0\d{8}$/.test(d)) return `${d.slice(0, 3)} ${d.slice(3, 7)} ${d.slice(7)}`;
    return String(p).trim() || d;   // ຮູບແບບອື່ນ ສະແດງຕາມທີ່ຜູ້ສະໝັກພິມ
  };
  const logoUrl = new URL("SSMI LOGO FINAL3.png", location.href).href;
  const rowsHtml = (list, times, startNo) => list.map((a, i) => `
    <tr>
      <td class="c">${startNo + i}</td>
      <td class="c t">${escapeHtml(times[i])}</td>
      <td><b>${escapeHtml(a.name || "-")}</b></td>
      <td>${escapeHtml(a.position || "-")}</td>
      <td>${escapeHtml(appBranchLabel(a))}</td>
      <td class="c ph">${escapeHtml(formatPhone(a.phone))}</td>
      <td class="note">${a.interviewMode === "online" ? "Online" : ""}</td>
    </tr>`).join("");
  /* ພາກ (ເຊົ້າ/ບ່າຍ) = ຫົວຂໍ້ + ຕາຕະລາງ ຢູ່ກ້ອນດຽວກັນ (ບໍ່ໃຫ້ຫົວຂໍ້ຄ້າງຢູ່ທ້າຍໜ້າ)
     ແຖວບົນສຸດຂອງ thead ບອກວັນ + ພາກ → ຖ້າຕາຕະລາງຍາວຂ້າມໜ້າ ຈະພິມຊ້ຳທຸກໜ້າ */
  const sessionHtml = (dayText, label, list, times, startNo, slot, dayHeadHtml = "") => !list.length ? "" : `
    <div class="keep">
    ${dayHeadHtml}
    <h3>${label} <span>· ${list.length} ຄົນ · ${times[0]}–${toHHMM(toMin(times[times.length - 1]) + slot)}</span></h3>
    <table>
      <colgroup>
        <col style="width:5%"><col style="width:6%"><col style="width:25%"><col style="width:29%">
        <col style="width:20%"><col style="width:9%"><col style="width:6%">
      </colgroup>
      <thead>
      <tr class="ctx"><th colspan="7">${escapeHtml(dayText)} · ${label}</th></tr>
      <tr>
        <th class="c">ລຳດັບ</th><th class="c">ເວລາ</th>
        <th>ຊື່ ແລະ ນາມສະກຸນ</th><th>ຕຳແໜ່ງທີ່ສະໝັກ</th><th>ບ່ອນສະໝັກ</th>
        <th class="c">ເບີໂທ</th><th>ໝາຍເຫດ</th>
      </tr></thead>
      <tbody>${rowsHtml(list, times, startNo)}</tbody>
    </table>
    </div>`;
  const daysHtml = pick.map(d => {
    const { am, pm, s, amTimes, pmTimes } = dayQueue(d);
    const slot = Math.max(5, Number(s.slotMinutes) || 20);
    const dayText = `ວັນ${dayLabel(d)}`;
    /* ຫົວຂໍ້ວັນ ຕິດໄປກັບພາກທຳອິດຂອງວັນນັ້ນ */
    const dayHead = `<h2>${escapeHtml(dayText)} <span>· ທັງໝົດ ${am.length + pm.length} ຄົນ · ຄົນລະ ${slot} ນາທີ</span></h2>`;
    return `<section class="day">
      ${sessionHtml(dayText, "ພາກເຊົ້າ", am, amTimes, 1, slot, am.length ? dayHead : "")}
      ${sessionHtml(dayText, "ພາກບ່າຍ", pm, pmTimes, am.length + 1, slot, am.length ? "" : dayHead)}
    </section>`;
  }).join("");

  const html = `<!doctype html><html lang="lo"><head><meta charset="utf-8">
<title>${escapeHtml(PDF_FILE_NAME)}</title>
<link href="https://fonts.googleapis.com/css2?family=Noto+Sans+Lao:wght@400;600;700&display=swap" rel="stylesheet">
<style>
  @page{ size: A4 landscape; margin: 12mm; }
  *{ box-sizing: border-box; }
  body{ font-family: "Noto Sans Lao", sans-serif; color: #0f172a; margin: 0; font-size: 10pt; }
  header{ display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 2px solid #4f46e5; padding-bottom: 6px; margin-bottom: 10px; }
  header h1{ margin: 0; font-size: 17pt; }
  .brand{ display: flex; align-items: center; gap: 12px; }
  .logo{ height: 52px; width: auto; object-fit: contain; }
  header p{ margin: 0; color: #475569; font-size: 9.5pt; text-align: right; }
  .day{ margin-bottom: 16px; }
  /* ຫົວຂໍ້ + ຕາຕະລາງ ຢູ່ໜ້າດຽວກັນ (ຖ້າຕາຕະລາງບໍ່ຍາວເກີນ 1 ໜ້າ) */
  .keep{ break-inside: avoid; page-break-inside: avoid; }
  h2, h3{ break-after: avoid; page-break-after: avoid; }
  thead{ display: table-header-group; }
  /* ແຖວບອກວັນ/ພາກ ໃນ thead — ເຊື່ອງໃນໜ້າທຳອິດບໍ່ໄດ້ ຈຶ່ງເຮັດໃຫ້ນ້ອຍ ແລະ ຈາງ */
  tr.ctx th{ background: #fff; color: #64748b; font-size: 8pt; font-weight: 600; border: 0; border-bottom: 1px solid #cbd5e1; padding: 0 0 2px; text-align: right; }
  .day + .day{ border-top: 1px dashed #94a3b8; padding-top: 10px; }
  h2{ font-size: 13.5pt; margin: 6px 0; color: #312e81; }
  h3{ font-size: 11.5pt; margin: 8px 0 4px; }
  h2 span, h3 span{ font-weight: 400; color: #64748b; font-size: 10pt; }
  /* table-layout: fixed + colgroup → ທຸກຕາຕະລາງມີຄວາມກວ້າງຖັນເທົ່າກັນ ເສັ້ນຈຶ່ງກົງກັນ */
  table{ width: 100%; border-collapse: collapse; table-layout: fixed; page-break-inside: auto; }
  /* 1 ຄົນ = 1 ແຖວ: ບໍ່ຂຶ້ນແຖວໃໝ່ — ຂໍ້ຄວາມຍາວເກີນຈະຖືກຕັດເປັນ … */
  th, td{ white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  td.ph{ font-variant-numeric: tabular-nums; font-size: 9pt; }
  td.note{ font-weight: 700; color: #4f46e5; text-align: center; }
  tr{ page-break-inside: avoid; }
  th, td{ border: 1px solid #cbd5e1; padding: 3px 5px; vertical-align: middle; line-height: 1.5; }
  th{ background: #eef2ff; font-size: 9pt; text-align: left; }
  td.c, th.c{ text-align: center; }
  td.t{ font-variant-numeric: tabular-nums; font-weight: 700; }
  footer{ margin-top: 10px; color: #64748b; font-size: 8.5pt; }
  @media screen{ body{ padding: 16px; } }
</style></head><body>
<header>
  <div class="brand">
    <img src="${logoUrl}" alt="SSMI" class="logo">
    <div><h1>ວາລະການສຳພາດພະນັກງານ</h1><div>SSMI — ສິນຊັບເມືອງເໜືອ</div></div>
  </div>
  <p>${pick.length} ວັນ · ທັງໝົດ ${total} ຄົນ<br>ພິມເມື່ອ ${laoDate(now)} ${laoTime(now)}</p>
</header>
${daysHtml}
<footer>ວາລະຂ້າງເທິງແມ່ນວາລະເວລາໂດຍປະມານ ອາດປ່ຽນແປງໄດ້ຕາມສະຖານະການ · ໃຫ້ທຸກທ່ານກະກຽມຄວາມພ້ອມ ພະນັກງານ HR ຈະຕິດຕໍ່ຫາເມື່ອໃກ້ຈະເຖິງວັນສຳພາດ · ຂໍໃຫ້ທຸກທ່ານໂຊກດີ.</footer>
</body></html>`;

  /* ພິມຜ່ານ iframe ທີ່ເຊື່ອງໄວ້ (ບໍ່ຖືກ browser ບລັອກເປັນ popup) */
  document.getElementById("queue-print-frame")?.remove();
  const frame = document.createElement("iframe");
  frame.id = "queue-print-frame";
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
  document.body.appendChild(frame);
  let printed = false;
  const doPrint = () => {
    if(printed) return;
    printed = true;
    /* ຊື່ໄຟລ໌ PDF ມາຈາກ title — ບາງ browser ໃຊ້ title ຂອງໜ້າຫຼັກ ຈຶ່ງປ່ຽນຊົ່ວຄາວ ແລ້ວຄືນຫຼັງພິມ */
    const oldTitle = document.title;
    document.title = PDF_FILE_NAME;
    const restore = () => { document.title = oldTitle; };
    try {
      frame.contentWindow.addEventListener("afterprint", restore, { once: true });
      frame.contentWindow.focus();
      frame.contentWindow.print();
    } catch (err){ console.error(err); }
    setTimeout(restore, 1500);   // print() ບາງ browser ບໍ່ລໍຖ້າ / ບໍ່ເກີດ afterprint
  };
  frame.onload = () => {
    const fontsReady = frame.contentDocument?.fonts?.ready || Promise.resolve();
    Promise.race([fontsReady, new Promise(r => setTimeout(r, 2500))]).then(doPrint);
  };
  const fdoc = frame.contentDocument;
  fdoc.open(); fdoc.write(html); fdoc.close();
  setTimeout(doPrint, 4000);   // ສຳຮອງ ຖ້າ onload ບໍ່ເກີດ
  logAction("queue_export", `Export ຕາຕະລາງສຳພາດ ${pick.map(dayLabel).join(", ")} (${total} ຄົນ)`,
    { targetType: "queue", details: { days: pick, total } });
}
$("queue-export-btn").addEventListener("click", exportQueuePdf);

$("queue-clear-btn").addEventListener("click", () => {
  const st = currentQueueState();
  const n = st.am.length + st.pm.length;
  if(!n) return;
  if(!confirm(`ລ້າງຄິວຂອງວັນ ${dayLabel(queueDay, true)} ທັງໝົດ ${n} ຄົນ? (ວັນອື່ນບໍ່ກະທົບ)`)) return;
  saveQueue({ am: [], pm: [] });
});

$("queue-filter-branch").addEventListener("change", e => { queueFilters.branch = e.target.value; renderQueueBoard(); });
$("queue-filter-dept").addEventListener("change",   e => { queueFilters.dept   = e.target.value; renderQueueBoard(); });
$("queue-filter-status").addEventListener("change", e => { queueFilters.status = e.target.value; renderQueueBoard(); });
$("queue-filter-q").addEventListener("input",       e => { queueFilters.q      = e.target.value; renderQueueBoard(); });

/* ==========================================================================
   ບັນທຶກລະບົບ (AUDIT LOG) — ເບິ່ງວ່າໃຜເຮັດຫຍັງ ເມື່ອໃດ (Realtime, ອ່ານໄດ້ສະເພາະ admin)
   ========================================================================== */
const AUDIT_PAGE = 300;
let auditUnsub = null;
let auditLimit = AUDIT_PAGE;
let auditRows = [];
const auditFilters = { group: "", actor: "", from: "", to: "", q: "" };

function startAuditLogs(){
  if(auditUnsub) return;
  subscribeAuditLogs();
}

function stopAuditLogs(){
  if(auditUnsub){ auditUnsub(); auditUnsub = null; }
  auditRows = [];
  auditLimit = AUDIT_PAGE;
}

function subscribeAuditLogs(){
  if(auditUnsub) auditUnsub();
  setStatus($("audit-status"), "ກຳລັງໂຫຼດ...");
  auditUnsub = onSnapshot(
    query(collection(db, AUDIT_COLLECTION), orderBy("at", "desc"), limit(auditLimit)),
    snap => {
      auditRows = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      $("audit-more-btn").hidden = snap.size < auditLimit;
      renderAuditFilterOptions();
      renderAuditLogs();
    },
    err => {
      console.error(err);
      setStatus($("audit-status"), "ໂຫຼດ Log ບໍ່ສຳເລັດ: " + err.message, "err");
      auditUnsub = null;
    });
}

const auditTime = r => r.at?.toDate ? r.at.toDate() : null;
const auditActor = r => r.actorEmail || r.actorUid || "-";

function renderAuditFilterOptions(){
  const groupSel = $("audit-filter-group");
  groupSel.innerHTML = `<option value="">ທັງໝົດ</option>` +
    Object.entries(AUDIT_GROUPS).map(([k, v]) => `<option value="${k}">${escapeHtml(v)}</option>`).join("");
  groupSel.value = auditFilters.group;

  const actors = [...new Set(auditRows.map(auditActor))].sort();
  if(auditFilters.actor && !actors.includes(auditFilters.actor)) actors.unshift(auditFilters.actor);
  const actorSel = $("audit-filter-actor");
  actorSel.innerHTML = `<option value="">ທຸກຄົນ</option>` +
    actors.map(a => `<option value="${escapeHtml(a)}">${escapeHtml(a)}</option>`).join("");
  actorSel.value = auditFilters.actor;
}

function filteredAuditRows(){
  const q = auditFilters.q.trim().toLowerCase();
  const from = auditFilters.from ? new Date(auditFilters.from + "T00:00:00") : null;
  const to = auditFilters.to ? new Date(auditFilters.to + "T23:59:59.999") : null;
  return auditRows.filter(r => {
    if(auditFilters.group && AUDIT_ACTIONS[r.action]?.group !== auditFilters.group) return false;
    if(auditFilters.actor && auditActor(r) !== auditFilters.actor) return false;
    const t = auditTime(r);
    if(from && t && t < from) return false;
    if(to && t && t > to) return false;
    if(q){
      const hay = [r.summary, r.targetLabel, r.actorEmail, AUDIT_ACTIONS[r.action]?.label]
        .filter(Boolean).join(" ").toLowerCase();
      if(!hay.includes(q)) return false;
    }
    return true;
  });
}

function formatAuditTime(r){
  const t = auditTime(r);
  if(!t) return "ກຳລັງບັນທຶກ...";
  return `${laoDate(t)} ${laoTime(t, true)}`;
}

function renderAuditLogs(){
  const listEl = $("audit-list");
  const rows = filteredAuditRows();
  setStatus($("audit-status"),
    `ສະແດງ ${rows.length} ຈາກ ${auditRows.length} ລາຍການລ່າສຸດ`);
  if(!rows.length){
    listEl.innerHTML = `<div class="admin-empty"><p>${auditRows.length ? "ບໍ່ພົບ Log ທີ່ກົງກັບຕົວກອງ" : "ຍັງບໍ່ມີ Log"}</p></div>`;
    return;
  }
  listEl.innerHTML = `
    <table class="audit-table">
      <thead><tr><th>ເວລາ</th><th>ຜູ້ໃຊ້</th><th>ການກະທຳ</th><th>ລາຍລະອຽດ</th><th>ໜ້າ</th></tr></thead>
      <tbody>${rows.map(r => {
        const meta = AUDIT_ACTIONS[r.action] || { label: r.action, group: "other" };
        return `<tr>
          <td class="audit-time" data-label="ເວລາ">${escapeHtml(formatAuditTime(r))}</td>
          <td class="audit-actor" data-label="ຜູ້ໃຊ້">${escapeHtml(auditActor(r))}</td>
          <td data-label="ການກະທຳ"><span class="audit-tag audit-tag--${escapeHtml(meta.group)}">${escapeHtml(meta.label)}</span></td>
          <td class="audit-summary" data-label="ລາຍລະອຽດ">${escapeHtml(r.summary || "")}</td>
          <td class="audit-page" data-label="ໜ້າ">${r.page === "interview" ? "ຜູ້ສຳພາດ" : "Admin"}</td>
        </tr>`;
      }).join("")}</tbody>
    </table>`;
}

/* ດາວໂຫຼດ CSV (ສະເພາະລາຍການທີ່ກົງກັບຕົວກອງ) — ມີ BOM ໃຫ້ Excel ອ່ານພາສາລາວໄດ້ */
function exportAuditCsv(){
  const rows = filteredAuditRows();
  const esc = v => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const lines = [["ເວລາ", "ຜູ້ໃຊ້", "ການກະທຳ", "ລາຍລະອຽດ", "ໜ້າ"].map(esc).join(",")]
    .concat(rows.map(r => [
      auditTime(r)?.toISOString() || "",
      auditActor(r),
      AUDIT_ACTIONS[r.action]?.label || r.action,
      r.summary || "",
      r.page || ""
    ].map(esc).join(",")));
  const blob = new Blob(["﻿" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `ssmi-audit-log-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

$("audit-filter-group").addEventListener("change", e => { auditFilters.group = e.target.value; renderAuditLogs(); });
$("audit-filter-actor").addEventListener("change", e => { auditFilters.actor = e.target.value; renderAuditLogs(); });
$("audit-filter-from").addEventListener("change",  e => { auditFilters.from  = e.target.value; renderAuditLogs(); });
$("audit-filter-to").addEventListener("change",    e => { auditFilters.to    = e.target.value; renderAuditLogs(); });
$("audit-filter-q").addEventListener("input",      e => { auditFilters.q     = e.target.value; renderAuditLogs(); });
$("audit-clear-btn").addEventListener("click", () => {
  Object.assign(auditFilters, { group: "", actor: "", from: "", to: "", q: "" });
  ["audit-filter-from", "audit-filter-to", "audit-filter-q"].forEach(id => { $(id).value = ""; });
  renderAuditFilterOptions();
  renderAuditLogs();
});
$("audit-export-btn").addEventListener("click", exportAuditCsv);
$("audit-more-btn").addEventListener("click", () => {
  auditLimit += AUDIT_PAGE;
  subscribeAuditLogs();
});

$("clear-filters-btn").addEventListener("click", () => {
  appFilters.branch = appFilters.dept = appFilters.status = appFilters.cond = appFilters.q = "";
  $("filter-search").value = "";
  renderAppFilterOptions();
  renderApplications();
});

/* ==========================================================================
   SETTINGS — อีเมลแจ้งเตือน HR + ตัวสร้างฟอร์มสมัครงาน
   เก็บใน Firestore: settings/notifications และ settings/applicationForm
   หน้าเว็บสาธารณะโหลดค่าพวกนี้ไป render ฟอร์ม/ส่งอีเมลโดยอัตโนมัติ
   ========================================================================== */
let formFields = [];

/* ຊ່ອງລະບົບ 3 ຊ່ອງ — ລຶບບໍ່ໄດ້ ແລະ ປ່ຽນປະເພດບໍ່ໄດ້ (Firestore rules ບັງຄັບໄວ້)
   ແຕ່ປ່ຽນຊື່ປ້າຍ 2 ພາສາ / ຈັດລຳດັບ / ປັບຄວາມກວ້າງ / ໃສ່ placeholder ໄດ້ */
const CORE_DEFAULTS = [
  { id: "core_name",  core: "name",  type: "text",  label_la: "ຊື່ ແລະ ນາມສະກຸນ", label_en: "Full name",    width: "half", required: true, placeholder: "" },
  { id: "core_email", core: "email", type: "email", label_la: "ອີເມວ",            label_en: "Email",        width: "half", required: true, placeholder: "" },
  { id: "core_phone", core: "phone", type: "tel",   label_la: "ເບີໂທລະສັບ",       label_en: "Phone number", width: "half", required: true, placeholder: "" }
];
const CORE_TITLE = { name: "ຊື່ ແລະ ນາມສະກຸນ", email: "ອີເມວ", phone: "ເບີໂທລະສັບ" };

/* ປະເພດຊ່ອງ — ຕໍ່ຈາກ form-defaults.js ແລ້ວເພີ່ມ email/tel ຖ້າຍັງບໍ່ມີ */
const ALL_FIELD_TYPES = (() => {
  const list = Array.isArray(FIELD_TYPES) ? [...FIELD_TYPES] : [{ value: "text", label: "ຂໍ້ຄວາມ" }];
  const extra = [
    { value: "email", label: "ອີເມວ" },
    { value: "tel",   label: "ເບີໂທລະສັບ" }
  ];
  extra.forEach(e => { if(!list.some(x => x.value === e.value)) list.push(e); });
  return list;
})();

function normalizeFormFields(fields, legacyCore){
  const list = (Array.isArray(fields) ? fields : []).map(f => ({ ...f }));
  /* ຂໍ້ມູນເກົ່າມີແຕ່ label ດຽວ — ເຕີມ label_la / width / type ໃຫ້ຄົບ */
  list.forEach(f => {
    f.label_la = f.label_la || f.label || "";
    f.label_en = f.label_en || "";
    f.label    = f.label_la;
    f.width    = f.width || "half";
    f.type     = f.type || "text";
    f.step     = Math.max(1, Math.min(9, Number(f.step) || 1));
  });
  const missing = [];
  CORE_DEFAULTS.forEach(def => {
    const found = list.find(f => f.core === def.core);
    if(found){
      found.id       = found.id || def.id;
      found.type     = def.type;
      found.required = true;
      found.label_la = found.label_la || found.label || def.label_la;
      found.label_en = found.label_en || def.label_en;
      found.width    = found.width || def.width;
      found.step     = Math.max(1, Math.min(9, Number(found.step) || 1));
    } else {
      missing.push({
        ...def,
        label_la: (legacyCore && legacyCore[def.core + "_la"]) || def.label_la,
        label_en: (legacyCore && legacyCore[def.core + "_en"]) || def.label_en
      });
    }
  });
  missing.forEach(f => { f.step = 1; });
  return [...missing, ...list];
}

let stepTitles = [];   // ຫົວຂໍ້ຂອງແຕ່ລະໜ້າ (1 ແຖວ = 1 ໜ້າ)

async function loadSettings(){
  if(FIREBASE_NOT_CONFIGURED) return;
  try {
    // 1. ดึงข้อมูลทีเดียว 3 อย่างรวมถึง interviewCriteria ด้วย
    const [notifSnap, formSnap, critSnap] = await Promise.all([
      getDoc(doc(db, SETTINGS_COLLECTION, "notifications")),
      getDoc(doc(db, SETTINGS_COLLECTION, "applicationForm")),
      getDoc(doc(db, SETTINGS_COLLECTION, "interviewCriteria")) // <-- โหลดหัวข้อ
    ]);

    const emails = (notifSnap.exists() && Array.isArray(notifSnap.data().emails) && notifSnap.data().emails.length)
      ? notifSnap.data().emails
      : HR_NOTIFY_EMAILS;
    $("notify-emails").value = emails.join("\n");

    formFields = formSnap.exists()
      ? normalizeFormFields(formSnap.data().fields, formSnap.data().coreFields)
      : normalizeFormFields(structuredClone(DEFAULT_FORM_FIELDS));

    stepTitles = (formSnap.exists() && Array.isArray(formSnap.data().stepTitles))
      ? formSnap.data().stepTitles : [];
    $("step-titles").value = stepTitles.join("\n");

    renderFormFields();

    // 2. นำข้อมูลหัวข้อคะแนนมาเตรียมแสดงผล
    const list = critSnap.exists() ? critSnap.data().criteria : null;
    interviewCriteria = (Array.isArray(list) && list.length) ? list : structuredClone(DEFAULT_CRITERIA);
    /* ຫົວຂໍ້ເກົ່າທີ່ຍັງບໍ່ມີ scale ແຍກ → ໃຊ້ຮູບແບບລວມເກົ່າ (ຖ້າມີ) */
    const legacyScale = (critSnap.exists() && CRIT_SCALES[critSnap.data().scale]) ? critSnap.data().scale : "rank5";
    interviewCriteria = interviewCriteria.map(c => ({ ...c, scale: CRIT_SCALES[c.scale] ? c.scale : legacyScale }));
    renderCriteria();

  } catch (err){
    console.error(err);
    setStatus($("notify-status"), "ໂຫຼດການຕັ້ງຄ່າບໍ່ສຳເລັດ: " + err.message, "err");
  }
}

/* ---------- อีเมลแจ้งเตือน ---------- */
/* ປຸ່ມ "ສົ່ງອີເມວທົດສອບ" — ເອີ້ນ /api/notify-application ດ້ວຍ { test: true }
   ຊ່ວຍກວດວ່າຕັ້ງຄ່າ RESEND_API_KEY / MAIL_FROM ໃນ Vercel ຖືກຕ້ອງແລ້ວຫຼືຍັງ */
$("test-email-btn").addEventListener("click", async () => {
  const btn = $("test-email-btn");
  btn.disabled = true;
  setStatus($("notify-status"), "ກຳລັງສົ່ງອີເມວທົດສອບ...");
  try {
    const res = await fetch("/api/notify-application", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ test: true })
    });
    const data = await res.json().catch(() => ({}));
    if(data.ok){
      logAction("notify_test", `ສົ່ງອີເມວທົດສອບໄປ ${data.sentTo} ອີເມວ`, { targetType: "settings", targetId: "notifications" });
      setStatus($("notify-status"), `ສົ່ງແລ້ວ ${data.sentTo} ອີເມວ — ກະລຸນາກວດເບິ່ງກ່ອງຈົດໝາຍ (ລວມທັງ Spam)`, "ok");
    } else {
      setStatus($("notify-status"), "ສົ່ງບໍ່ສຳເລັດ: " + (data.error || res.status), "err");
    }
  } catch (err){
    setStatus($("notify-status"),
      "ເອີ້ນ /api/notify-application ບໍ່ໄດ້ — ໜ້ານີ້ຕ້ອງເປີດຜ່ານເວັບຈິງ (Vercel) ບໍ່ແມ່ນ Live Server", "err");
  } finally {
    btn.disabled = false;
  }
});

$("notify-form").addEventListener("submit", async e => {
  e.preventDefault();
  const emails = $("notify-emails").value
    .split("\n").map(s => s.trim()).filter(Boolean);
  const bad = emails.find(em => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em));
  if(bad){
    setStatus($("notify-status"), `ຮູບແບບອີເມວບໍ່ຖືກຕ້ອງ: ${bad}`, "err");
    return;
  }
  if(!emails.length){
    setStatus($("notify-status"), "ກະລຸນາໃສ່ອີເມວຢ່າງໜ້ອຍ 1 ລາຍການ", "err");
    return;
  }
  try {
    await setDoc(doc(db, SETTINGS_COLLECTION, "notifications"), { emails });
    logAction("settings_notify", `ຕັ້ງອີເມວແຈ້ງເຕືອນ ${emails.length} ອີເມວ: ${emails.join(", ")}`,
      { targetType: "settings", targetId: "notifications" });
    setStatus($("notify-status"), `ບັນທຶກຮຽບຮ້ອຍ (${emails.length} ອີເມວ) — ໃບສະໝັກໃໝ່ຈະແຈ້ງໄປຫາອີເມວຊຸດນີ້`, "ok");
  } catch (err){
    console.error(err);
    setStatus($("notify-status"), "ບັນທຶກບໍ່ສຳເລັດ: " + err.message, "err");
  }
});

/* ---------- ตัวสร้างฟอร์ม (จัดการทุกช่อง รวมช่องระบบ) ---------- */
const formFieldsContainer = $("form-fields-container");
/* ຊ່ອງທີ່ກາງຢູ່ (ຈື່ດ້ວຍ id ເພື່ອບໍ່ໃຫ້ພັບເອງຕອນຍ້າຍ/ລຶບ/ເພີ່ມ) */
const openFieldIds = new Set();
const fieldKeyOf = (f, idx) => f.id || "idx" + idx;

/* ແຖວສະຫຼຸບຂອງ 1 ຊ່ອງ (ສະແດງຕອນພັບ) */
function fieldHeadMeta(f){
  const typeLabel = ALL_FIELD_TYPES.find(t => t.value === f.type)?.label || f.type;
  return [typeLabel, `ໜ້າທີ ${Number(f.step) || 1}`, f.required || f.core ? "ບັງຄັບກອກ" : "ບໍ່ບັງຄັບ",
    f.core ? "ຊ່ອງລະບົບ" : ""].filter(Boolean).join(" · ");
}

function fieldBlockHtml(f, idx, total){
  const isCore = !!f.core;
  const typeOpts = ALL_FIELD_TYPES.map(t =>
    `<option value="${t.value}" ${t.value === f.type ? "selected" : ""}>${t.label}</option>`).join("");
  const isSelect = f.type === "select";
  const isFile = f.type === "file" || f.type === "image";
  const open = openFieldIds.has(fieldKeyOf(f, idx));
  return `
    <div class="position-edit-block form-field-block ${open ? "is-open" : ""}" data-idx="${idx}" data-fkey="${escapeHtml(fieldKeyOf(f, idx))}">
      <div class="ff-head" data-ff-toggle role="button" tabindex="0" aria-expanded="${open}">
        <span class="ff-num">${idx + 1}</span>
        <div class="ff-head-main">
          <b class="ff-head-title">${escapeHtml(f.label_la || f.label || "(ຍັງບໍ່ໄດ້ຕັ້ງຊື່)")}</b>
          <span class="ff-head-meta">${escapeHtml(fieldHeadMeta(f))}</span>
        </div>
        <div class="field-block-actions">
          <button type="button" class="btn btn--ghost btn--sm" data-ff-move="up" ${idx === 0 ? "disabled" : ""} title="ເລື່ອນຂຶ້ນ">↑</button>
          <button type="button" class="btn btn--ghost btn--sm" data-ff-move="down" ${idx === total - 1 ? "disabled" : ""} title="ເລື່ອນລົງ">↓</button>
          ${isCore
            ? `<span class="ff-locked" title="ຊ່ອງລະບົບ ລຶບບໍ່ໄດ້">🔒</span>`
            : `<button type="button" class="btn btn--danger btn--sm" data-ff-remove title="ລຶບຊ່ອງນີ້">ລຶບ</button>`}
        </div>
        <span class="ff-chevron" aria-hidden="true">▾</span>
      </div>
      <div class="ff-body"><div class="ff-body-inner">

      <div class="field-grid">
        <label class="field">
          <span>ຊື່ຊ່ອງ (ພາສາລາວ) <em>*</em></span>
          <input type="text" class="ff-label-la" value="${escapeHtml(f.label_la || f.label || "")}">
        </label>
        <label class="field">
          <span>ຊື່ຊ່ອງ (English)</span>
          <input type="text" class="ff-label-en" value="${escapeHtml(f.label_en || "")}">
        </label>
      </div>

      <div class="field-grid">
        <label class="field">
          <span>ປະເພດຊ່ອງ${isCore ? " (ຊ່ອງລະບົບ ປ່ຽນບໍ່ໄດ້)" : ""}</span>
          <select class="ff-type" ${isCore ? "disabled" : ""}>${typeOpts}</select>
        </label>
        <label class="field">
          <span>ຢູ່ໜ້າທີ (ຂັ້ນຕອນ)</span>
          <select class="ff-step">
            ${[1,2,3,4,5,6,7,8,9].map(n =>
              `<option value="${n}" ${Number(f.step || 1) === n ? "selected" : ""}>ໜ້າທີ ${n}${
                (stepTitles[n-1] || "").trim() ? " — " + escapeHtml(stepTitles[n-1].trim()) : ""}</option>`).join("")}
          </select>
        </label>
        <label class="field">
          <span>ຄວາມກວ້າງໃນຟອມ</span>
          <select class="ff-width">
            <option value="half" ${f.width !== "full" ? "selected" : ""}>ເຄິ່ງແຖວ (2 ຊ່ອງຕໍ່ແຖວ)</option>
            <option value="full" ${f.width === "full" ? "selected" : ""}>ເຕັມແຖວ</option>
          </select>
        </label>
      </div>

      <div class="field-grid">
        <label class="field ff-placeholder-wrap" ${isFile || isSelect ? "hidden" : ""}>
          <span>ຂໍ້ຄວາມຕົວຢ່າງໃນຊ່ອງ (placeholder)</span>
          <input type="text" class="ff-placeholder" value="${escapeHtml(f.placeholder || "")}">
        </label>
        <label class="field field--check">
          <span>&nbsp;</span>
          <label class="check-inline">
            <input type="checkbox" class="ff-required" ${f.required ? "checked" : ""} ${isCore ? "disabled" : ""}>
            <span>ບັງຄັບກອກ${isCore ? " (ຊ່ອງລະບົບ ບັງຄັບສະເໝີ)" : ""}</span>
          </label>
        </label>
      </div>

      <label class="field ff-options-wrap" ${isSelect ? "" : "hidden"}>
        <span>ຕົວເລືອກ (1 ແຖວ = 1 ຕົວເລືອກ) — ໃຊ້ກັບປະເພດ "ຕົວເລືອກ" ເທົ່ານັ້ນ</span>
        <textarea class="ff-options" rows="3">${escapeHtml((f.options || []).join("\n"))}</textarea>
      </label>
      </div></div>
    </div>
  `;
}

function renderFormFields(){
  formFieldsContainer.innerHTML = formFields.length
    ? formFields.map((f, i) => fieldBlockHtml(f, i, formFields.length)).join("")
    : `<div class="admin-empty"><p>ຍັງບໍ່ມີຊ່ອງກອກ</p></div>`;

  formFieldsContainer.querySelectorAll(".form-field-block").forEach(block => {
    const idx = Number(block.dataset.idx);
    block.querySelector("[data-ff-remove]")?.addEventListener("click", () => {
      const nm = formFields[idx].label_la || formFields[idx].label || "";
      if(!confirm(`ລຶບຊ່ອງ "${nm}" ? (ມີຜົນເມື່ອກົດ "ບັນທຶກຟອມ")`)) return;
      collectFormFieldsFromDom();
      formFields.splice(idx, 1);
      renderFormFields();
    });
    block.querySelector('[data-ff-move="up"]').addEventListener("click", () => {
      collectFormFieldsFromDom();
      [formFields[idx - 1], formFields[idx]] = [formFields[idx], formFields[idx - 1]];
      renderFormFields();
    });
    block.querySelector('[data-ff-move="down"]').addEventListener("click", () => {
      collectFormFieldsFromDom();
      [formFields[idx + 1], formFields[idx]] = [formFields[idx], formFields[idx + 1]];
      renderFormFields();
    });
    // แสดง/ซ่อนช่อง "ตัวเลือก" และ placeholder ตามประเภทที่เลือก
    block.querySelector(".ff-type").addEventListener("change", e => {
      const v = e.target.value;
      block.querySelector(".ff-options-wrap").hidden = v !== "select";
      block.querySelector(".ff-placeholder-wrap").hidden = (v === "select" || v === "file" || v === "image");
    });
    /* ກົດແຖວຫົວ = ກາງ/ພັບ (ສະໄລ້) — ຍົກເວັ້ນກົດປຸ່ມ ↑ ↓ ລຶບ */
    const head = block.querySelector("[data-ff-toggle]");
    const toggle = () => {
      const open = block.classList.toggle("is-open");
      head.setAttribute("aria-expanded", open);
      if(open) openFieldIds.add(block.dataset.fkey); else openFieldIds.delete(block.dataset.fkey);
    };
    head.addEventListener("click", e => { if(!e.target.closest("button")) toggle(); });
    head.addEventListener("keydown", e => {
      if((e.key === "Enter" || e.key === " ") && e.target === head){ e.preventDefault(); toggle(); }
    });
    /* ອັບເດດແຖວຫົວທັນທີທີ່ພິມ / ປ່ຽນ */
    const refreshHead = () => {
      const tmp = {
        label_la: block.querySelector(".ff-label-la").value.trim(),
        type: block.querySelector(".ff-type").value,
        step: block.querySelector(".ff-step").value,
        required: block.querySelector(".ff-required").checked,
        core: formFields[idx]?.core
      };
      block.querySelector(".ff-head-title").textContent = tmp.label_la || "(ຍັງບໍ່ໄດ້ຕັ້ງຊື່)";
      block.querySelector(".ff-head-meta").textContent = fieldHeadMeta(tmp);
    };
    block.querySelectorAll(".ff-label-la, .ff-type, .ff-step, .ff-required")
      .forEach(el => el.addEventListener(el.tagName === "INPUT" && el.type === "text" ? "input" : "change", refreshHead));
  });
}

function collectFormFieldsFromDom(){
  const blocks = [...formFieldsContainer.querySelectorAll(".form-field-block")];
  if(!blocks.length) return;
  const snapshot = formFields;
  formFields = blocks.map((block, i) => {
    const existing = snapshot[Number(block.dataset.idx)] || {};
    const labelLa = block.querySelector(".ff-label-la").value.trim();
    return {
      id: existing.id || "f" + Date.now().toString(36) + i,
      core: existing.core || null,                       // ຊ່ອງລະບົບຮັກສາເຄື່ອງໝາຍໄວ້
      label_la: labelLa,
      label_en: block.querySelector(".ff-label-en").value.trim(),
      label: labelLa,                                    // ເກັບໄວ້ເຜື່ອໂຄດເກົ່າ
      type: existing.core ? existing.type : block.querySelector(".ff-type").value,
      required: existing.core ? true : block.querySelector(".ff-required").checked,
      width: block.querySelector(".ff-width").value,
      step: Math.max(1, Math.min(9, Number(block.querySelector(".ff-step").value) || 1)),
      placeholder: block.querySelector(".ff-placeholder").value.trim(),
      options: block.querySelector(".ff-options").value
        .split("\n").map(s => s.trim()).filter(Boolean)
    };
  });
}

$("step-titles").addEventListener("input", () => {
  stepTitles = $("step-titles").value.split("\n").map(x => x.trim());
  collectFormFieldsFromDom();
  renderFormFields();
});

$("add-form-field-btn").addEventListener("click", () => {
  collectFormFieldsFromDom();
  const newId = "f" + Date.now().toString(36);
  openFieldIds.add(newId);   // ຊ່ອງໃໝ່ ໃຫ້ກາງໄວ້ເລີຍ
  formFields.push({
    id: newId,
    core: null, label_la: "", label_en: "", label: "",
    type: "text", required: false, width: "half", placeholder: "", options: [],
    step: Math.max(1, ...formFields.map(f => Number(f.step) || 1), 1)
  });
  renderFormFields();
  const blocks = formFieldsContainer.querySelectorAll(".ff-label-la");
  const last = blocks[blocks.length - 1];
  last?.closest(".form-field-block")?.scrollIntoView({ behavior: "smooth", block: "center" });
  setTimeout(() => last?.focus({ preventScroll: true }), 300);
});

/* ກາງ / ພັບ ທຸກຊ່ອງ */
$("ff-expand-all").addEventListener("click", () => {
  formFieldsContainer.querySelectorAll(".form-field-block").forEach(b => {
    b.classList.add("is-open"); openFieldIds.add(b.dataset.fkey);
    b.querySelector("[data-ff-toggle]").setAttribute("aria-expanded", "true");
  });
});
$("ff-collapse-all").addEventListener("click", () => {
  formFieldsContainer.querySelectorAll(".form-field-block").forEach(b => {
    b.classList.remove("is-open"); openFieldIds.delete(b.dataset.fkey);
    b.querySelector("[data-ff-toggle]").setAttribute("aria-expanded", "false");
  });
});

/* ສະແດງຕົວຢ່າງຟອມ — ສົ່ງຟອມທີ່ກຳລັງແກ້ (ຍັງບໍ່ໄດ້ບັນທຶກ) ໄປໜ້າເວັບສາທາລະນະ ໃນໂໝດ preview */
const previewOverlay = $("form-preview-overlay");
$("preview-form-btn").addEventListener("click", () => {
  collectFormFieldsFromDom();
  const titles = $("step-titles").value.split("\n").map(x => x.trim());
  while(titles.length && !titles[titles.length - 1]) titles.pop();
  try {
    localStorage.setItem("ssmi-form-preview", JSON.stringify({ fields: normalizeFormFields(formFields), stepTitles: titles }));
  } catch (err){
    setStatus($("form-fields-status"), "ເປີດຕົວຢ່າງບໍ່ໄດ້ (browser ບລັອກ localStorage)", "err");
    return;
  }
  $("form-preview-frame").src = "index.html?preview=form&t=" + Date.now();
  previewOverlay.hidden = false;
  document.body.style.overflow = "hidden";
});
function closeFormPreview(){
  previewOverlay.hidden = true;
  document.body.style.overflow = "";
  $("form-preview-frame").src = "about:blank";
}
$("form-preview-close").addEventListener("click", closeFormPreview);
previewOverlay.addEventListener("click", e => { if(e.target === previewOverlay) closeFormPreview(); });
document.addEventListener("keydown", e => { if(e.key === "Escape" && !previewOverlay.hidden) closeFormPreview(); });
window.addEventListener("message", e => {
  if(e.origin === location.origin && e.data?.type === "ssmi-preview-close") closeFormPreview();
});
document.querySelectorAll("[data-preview-width]").forEach(btn => btn.addEventListener("click", () => {
  document.querySelectorAll("[data-preview-width]").forEach(b => b.classList.toggle("is-active", b === btn));
  $("form-preview-frame").style.maxWidth = btn.dataset.previewWidth;
}));

$("save-form-fields-btn").addEventListener("click", async () => {
  collectFormFieldsFromDom();
  formFields = normalizeFormFields(formFields);   // ກັນຊ່ອງລະບົບຫາຍ
  const empty = formFields.find(f => !f.label_la);
  if(empty){
    setStatus($("form-fields-status"), "ທຸກຊ່ອງຕ້ອງມີ \"ຊື່ຊ່ອງ (ພາສາລາວ)\" — ກອກໃຫ້ຄົບກ່ອນບັນທຶກ", "err");
    return;
  }
  const badSelect = formFields.find(f => f.type === "select" && !f.options.length);
  if(badSelect){
    setStatus($("form-fields-status"), `ຊ່ອງ "${badSelect.label_la}" ເປັນປະເພດຕົວເລືອກ ແຕ່ຍັງບໍ່ໄດ້ໃສ່ຕົວເລືອກ`, "err");
    return;
  }
  try {
    stepTitles = $("step-titles").value.split("\n").map(x => x.trim());
    while(stepTitles.length && !stepTitles[stepTitles.length - 1]) stepTitles.pop();
    await setDoc(doc(db, SETTINGS_COLLECTION, "applicationForm"),
      { fields: formFields, stepTitles }, { merge: true });
    const stepCount = new Set(formFields.map(f => Number(f.step) || 1)).size;
    logAction("settings_form", `ແກ້ໄຂຟອມສະໝັກ (${formFields.length} ຊ່ອງ · ${stepCount} ຂັ້ນຕອນ)`,
      { targetType: "settings", targetId: "applicationForm" });
    setStatus($("form-fields-status"),
      `ບັນທຶກຟອມຮຽບຮ້ອຍ (${formFields.length} ຊ່ອງ · ${stepCount} ຂັ້ນຕອນ) — ໜ້າເວັບສາທາລະນະໃຊ້ຟອມໃໝ່ທັນທີ`, "ok");
    renderFormFields();
  } catch (err){
    console.error(err);
    setStatus($("form-fields-status"), "ບັນທຶກບໍ່ສຳເລັດ: " + err.message, "err");
  }
});


/* ==========================================================================
   ບັນຊີຜູ້ໃຊ້ງານລະບົບ (staff) — admin / ຜູ້ສຳພາດ
   ເກັບໃນ Firestore: staff/{uid} = { role, name }
   ບັນຊີທີ່ບໍ່ມີ doc ຢູ່ໃນນີ້ ຈະບໍ່ມີສິດເຂົ້າລະບົບ (ຕາມ firestore.rules)
   ========================================================================== */
const ROLE_LABEL = { admin: "ຜູ້ດູແລລະບົບ", interviewer: "ຜູ້ສຳພາດ (ອ່ານຢ່າງດຽວ)" };
let staffList = [];

async function loadStaff(){
  const listEl = $("staff-list");
  listEl.innerHTML = `<p class="admin-loading">ກຳລັງໂຫຼດບັນຊີ...</p>`;
  try {
    const snap = await getDocs(collection(db, STAFF_COLLECTION));
    staffList = snap.docs.map(d => ({ uid: d.id, ...d.data() }));
    renderStaff();
  } catch (err){
    console.error(err);
    listEl.innerHTML = `<p class="admin-error">ໂຫຼດບັນຊີບໍ່ສຳເລັດ: ${escapeHtml(err.message)}</p>`;
  }
}
/* ==========================================================================
   หัวข้อให้คะแนนตอนสัมภาษณ์ (Interview Criteria)
   ========================================================================== */
let interviewCriteria = [];
/* ຮູບແບບການໃຫ້ຄະແນນ (ຕັ້ງແຍກແຕ່ລະຫົວຂໍ້) — ຕ້ອງກົງກັບ SCALES ໃນ interview.js */
const CRIT_SCALES = {
  rank5: "ຄະແນນ 0–5",
  rate5: "ຄະແນນ 1–5",
  pass3: "ບໍ່ຜ່ານ / ພິຈາລະນາ / ຜ່ານ"
};

const DEFAULT_CRITERIA = [
  { id: "c1", label_la: "ບຸກຄະລິກກະພາບ ແລະ ການສື່ສານ", label_en: "Personality & communication" },
  { id: "c2", label_la: "ຄວາມຮູ້ ແລະ ທັກສະໃນສາຍງານ",   label_en: "Knowledge & job skills" },
  { id: "c3", label_la: "ປະສົບການເຮັດວຽກ",              label_en: "Work experience" },
  { id: "c4", label_la: "ທັດສະນະຄະຕິ ແລະ ຄວາມກະຕືລືລົ້ນ", label_en: "Attitude & motivation" },
  { id: "c5", label_la: "ຄວາມເໝາະສົມກັບອົງກອນ",         label_en: "Fit with the organisation" }
];
const criteriaContainer = $("criteria-container");

function criterionBlockHtml(c, idx, total){
  return `
    <div class="position-edit-block form-field-block criterion-block" data-idx="${idx}">
      <div class="position-edit-head">
        <span class="position-edit-label">ຫົວຂໍ້ທີ ${idx + 1}</span>
        <div class="field-block-actions">
          <button type="button" class="btn btn--ghost btn--sm" data-crit-move="up" ${idx === 0 ? "disabled" : ""}>↑</button>
          <button type="button" class="btn btn--ghost btn--sm" data-crit-move="down" ${idx === total - 1 ? "disabled" : ""}>↓</button>
          <button type="button" class="btn btn--danger btn--sm" data-crit-remove>ລຶບຫົວຂໍ້ນີ້</button>
        </div>
      </div>
      <div class="field-grid">
        <label class="field">
          <span>ຊື່ຫົວຂໍ້ (ພາສາລາວ) <em>*</em></span>
          <input type="text" class="crit-label-la" value="${escapeHtml(c.label_la || c.label || "")}">
        </label>
        <label class="field">
          <span>ຊື່ຫົວຂໍ້ (English)</span>
          <input type="text" class="crit-label-en" value="${escapeHtml(c.label_en || "")}">
        </label>
      </div>
      <label class="field crit-scale-field">
        <span>ຮູບແບບການໃຫ້ຄະແນນຂອງຫົວຂໍ້ນີ້</span>
        <select class="crit-scale">
          ${Object.entries(CRIT_SCALES).map(([k, v]) =>
            `<option value="${k}" ${(c.scale || "rank5") === k ? "selected" : ""}>${escapeHtml(v)}</option>`).join("")}
        </select>
      </label>
    </div>
  `;
}

function renderCriteria(){
  criteriaContainer.innerHTML = interviewCriteria.length
    ? interviewCriteria.map((c, i) => criterionBlockHtml(c, i, interviewCriteria.length)).join("")
    : `<div class="admin-empty"><p>ຍັງບໍ່ມີຫົວຂໍ້ໃຫ້ຄະແນນ</p></div>`;

  criteriaContainer.querySelectorAll(".criterion-block").forEach(block => {
    const idx = Number(block.dataset.idx);
    block.querySelector("[data-crit-remove]")?.addEventListener("click", () => {
      const nm = interviewCriteria[idx].label_la || interviewCriteria[idx].label || "";
      if(!confirm(`ລຶບຫົວຂໍ້ "${nm}" ? (ມີຜົນເມື່ອກົດ "ບັນທຶກຫົວຂໍ້ຄະແນນ")`)) return;
      collectCriteriaFromDom();
      interviewCriteria.splice(idx, 1);
      renderCriteria();
    });
    block.querySelector('[data-crit-move="up"]').addEventListener("click", () => {
      collectCriteriaFromDom();
      [interviewCriteria[idx - 1], interviewCriteria[idx]] = [interviewCriteria[idx], interviewCriteria[idx - 1]];
      renderCriteria();
    });
    block.querySelector('[data-crit-move="down"]').addEventListener("click", () => {
      collectCriteriaFromDom();
      [interviewCriteria[idx + 1], interviewCriteria[idx]] = [interviewCriteria[idx], interviewCriteria[idx + 1]];
      renderCriteria();
    });
  });
}

function collectCriteriaFromDom(){
  const blocks = [...criteriaContainer.querySelectorAll(".criterion-block")];
  if(!blocks.length) {
    interviewCriteria = [];
    return;
  }
  const snapshot = interviewCriteria;
  interviewCriteria = blocks.map((block, i) => {
    const existing = snapshot[Number(block.dataset.idx)] || {};
    const labelLa = block.querySelector(".crit-label-la").value.trim();
    return {
      id: existing.id || "c" + Date.now().toString(36) + i,
      label_la: labelLa,
      label_en: block.querySelector(".crit-label-en").value.trim(),
      label: labelLa,
      scale: CRIT_SCALES[block.querySelector(".crit-scale")?.value] ? block.querySelector(".crit-scale").value : "rank5"
    };
  });
}

$("add-criterion-btn").addEventListener("click", () => {
  collectCriteriaFromDom();
  interviewCriteria.push({
    id: "c" + Date.now().toString(36),
    label_la: "", label_en: "", label: "", scale: "rate5"
  });
  renderCriteria();
  const blocks = criteriaContainer.querySelectorAll(".crit-label-la");
  blocks[blocks.length - 1]?.focus();
});

$("save-criteria-btn").addEventListener("click", async () => {
  collectCriteriaFromDom();
  const empty = interviewCriteria.find(c => !c.label_la);
  if(empty){
    setStatus($("criteria-status"), "ທຸກຫົວຂໍ້ຕ້ອງມີ \"ຊື່ຫົວຂໍ້ (ພາສາລາວ)\" — ກອກໃຫ້ຄົບກ່ອນບັນທຶກ", "err");
    return;
  }
  try {
    await setDoc(doc(db, SETTINGS_COLLECTION, "interviewCriteria"), { criteria: interviewCriteria }, { merge: true });
    logAction("settings_criteria", `ແກ້ໄຂຫົວຂໍ້ຄະແນນ (${interviewCriteria.length} ຫົວຂໍ້): ${interviewCriteria.map(c => `${c.label_la} [${CRIT_SCALES[c.scale] || c.scale}]`).join(", ")}`,
      { targetType: "settings", targetId: "interviewCriteria" });
    setStatus($("criteria-status"), `ບັນທຶກຮຽບຮ້ອຍ (${interviewCriteria.length} ຫົວຂໍ້)`, "ok");
    renderCriteria();
  } catch (err){
    console.error(err);
    setStatus($("criteria-status"), "ບັນທຶກບໍ່ສຳເລັດ: " + err.message, "err");
  }
});

/* ລາຍຊື່ຜູ້ໃຊ້: ຄົ້ນຫາ + ກອງບົດບາດ + ແບ່ງໜ້າ */
const staffView = { q: "", role: "", page: 1, size: 10 };

function filteredStaff(){
  const q = staffView.q.trim().toLowerCase();
  return staffList
    .filter(st => !staffView.role || st.role === staffView.role)
    .filter(st => !q || [st.name, st.email, st.uid].filter(Boolean).join(" ").toLowerCase().includes(q))
    .sort((a, b) => (a.role || "").localeCompare(b.role || "")
      || (a.name || a.email || "").localeCompare(b.name || b.email || ""));
}

function renderStaffPager(total, pages){
  const pager = $("staff-pager");
  if(total <= staffView.size){
    pager.innerHTML = total ? `<span>ທັງໝົດ ${total} ຄົນ</span>` : "";
    return;
  }
  pager.innerHTML = `
    <button type="button" class="btn btn--ghost btn--sm" data-staff-page="prev" ${staffView.page <= 1 ? "disabled" : ""}>‹ ກ່ອນໜ້າ</button>
    <span>ໜ້າ ${staffView.page} / ${pages} · ທັງໝົດ ${total} ຄົນ</span>
    <button type="button" class="btn btn--ghost btn--sm" data-staff-page="next" ${staffView.page >= pages ? "disabled" : ""}>ຖັດໄປ ›</button>`;
}

function renderStaff(){
  const listEl = $("staff-list");
  if(!staffList.length){
    listEl.innerHTML = `<div class="admin-empty"><p>ຍັງບໍ່ໄດ້ກຳນົດບົດບາດໃຫ້ບັນຊີໃດເລີຍ</p>
      <p class="admin-empty-sub">ກົດ "+ ເພີ່ມຜູ້ໃຊ້" ເພື່ອສ້າງບັນຊີທຳອິດ</p></div>`;
    renderStaffPager(0, 0);
    return;
  }
  const all = filteredStaff();
  const pages = Math.max(1, Math.ceil(all.length / staffView.size));
  staffView.page = Math.min(Math.max(1, staffView.page), pages);
  renderStaffPager(all.length, pages);
  if(!all.length){
    listEl.innerHTML = `<div class="admin-empty"><p>ບໍ່ພົບຜູ້ໃຊ້ທີ່ກົງກັບການຄົ້ນຫາ</p></div>`;
    return;
  }
  listEl.innerHTML = all
    .slice((staffView.page - 1) * staffView.size, staffView.page * staffView.size)
    .map(st => `
      <div class="dept-admin-card" data-uid="${escapeHtml(st.uid)}">
        <div class="dept-admin-main">
          <span class="dept-code">${st.role === "admin" ? "ADMIN" : "VIEW"}</span>
          <div class="dept-admin-info">
            <h3>${escapeHtml(st.name || "(ບໍ່ໄດ້ໃສ່ຊື່)")}</h3>
            <div class="dept-admin-meta">
              <span>${escapeHtml(ROLE_LABEL[st.role] || st.role || "-")}</span>
              ${st.email ? `<span>📧 ${escapeHtml(st.email)}</span>` : ""}
              <span style="font-family:monospace">${escapeHtml(st.uid)}</span>
            </div>
          </div>
        </div>
        <div class="dept-admin-actions">
          <button class="btn btn--ghost btn--sm" data-staff-edit>ແກ້ໄຂ</button>
          <button class="btn btn--danger btn--sm" data-staff-remove>ລຶບ</button>
        </div>
      </div>`).join("");

  listEl.querySelectorAll(".dept-admin-card").forEach(card => {
    const uid = card.dataset.uid;
    const st = staffList.find(x => x.uid === uid);
    card.querySelector("[data-staff-edit]").addEventListener("click", () => startEditStaff(st));
    card.querySelector("[data-staff-remove]").addEventListener("click", async () => {
      if(uid === auth.currentUser?.uid){
        setStatus($("staff-list-status"), "ລຶບບັນຊີຂອງຕົວເອງບໍ່ໄດ້ — ຈະເຂົ້າລະບົບບໍ່ໄດ້ອີກ", "err");
        return;
      }
      if(!confirm(`ລຶບການກຳນົດບົດບາດຂອງ "${st.name || st.uid}" ?\nຫຼັງລຶບແລ້ວ ບັນຊີນີ້ຈະເຂົ້າລະບົບບໍ່ໄດ້ອີກ (ທັງໜ້າ admin ແລະ ໜ້າຜູ້ສຳພາດ)`)) return;
      try {
        await deleteDoc(doc(db, STAFF_COLLECTION, uid));
        logAction("staff_remove", `ລຶບບົດບາດຂອງ ${st.name || st.email || uid}`,
          { targetType: "staff", targetId: uid, targetLabel: st.name || st.email || "" });
        setStatus($("staff-list-status"), `ລຶບບົດບາດຂອງ ${st.name || st.email || uid} ຮຽບຮ້ອຍ`, "ok");
        await loadStaff();
      } catch (err){
        console.error(err);
        setStatus($("staff-list-status"), "ລຶບບໍ່ສຳເລັດ: " + err.message, "err");
      }
    });
  });
}

/* ຕົວຄວບຄຸມລາຍຊື່ຜູ້ໃຊ້ */
$("staff-search").addEventListener("input", e => { staffView.q = e.target.value; staffView.page = 1; renderStaff(); });
$("staff-role-filter").addEventListener("change", e => { staffView.role = e.target.value; staffView.page = 1; renderStaff(); });
$("staff-page-size").addEventListener("change", e => { staffView.size = Number(e.target.value) || 10; staffView.page = 1; renderStaff(); });
$("staff-pager").addEventListener("click", e => {
  const b = e.target.closest("[data-staff-page]");
  if(!b) return;
  staffView.page += b.dataset.staffPage === "next" ? 1 : -1;
  renderStaff();
});

/* ---------- ໜ້າຕ່າງ ເພີ່ມ / ແກ້ໄຂຜູ້ໃຊ້ ---------- */
const staffOverlay = $("staff-overlay");
function openStaffModal(mode){
  const isEdit = mode === "edit";
  $("staff-modal-title").textContent = isEdit ? "ແກ້ໄຂຜູ້ໃຊ້" : "ເພີ່ມຜູ້ໃຊ້ໃໝ່";
  $("staff-create-section").hidden = isEdit;
  $("staff-manual").open = isEdit;
  $("staff-manual").classList.toggle("is-edit", isEdit);
  setStatus($("create-user-status"), "");
  staffOverlay.hidden = false;
  document.body.style.overflow = "hidden";
  setTimeout(() => (isEdit ? $("staff-name") : $("new-user-email")).focus(), 50);
}
function closeStaffModal(){
  staffOverlay.hidden = true;
  document.body.style.overflow = "";
  cancelEditStaff();
}
$("open-add-user-btn").addEventListener("click", () => { cancelEditStaff(); openStaffModal("create"); });
$("staff-close").addEventListener("click", closeStaffModal);
staffOverlay.addEventListener("click", e => { if(e.target === staffOverlay) closeStaffModal(); });
document.addEventListener("keydown", e => { if(e.key === "Escape" && !staffOverlay.hidden) closeStaffModal(); });

/* ==========================================================================
   ສ້າງບັນຊີໃໝ່ຈາກໜ້ານີ້ໂດຍກົງ (ຜ່ານ /api/create-staff)
   ບໍ່ຕ້ອງເຂົ້າ Firebase Console → Authentication ອີກຕໍ່ໄປ
   ========================================================================== */
$("create-user-btn").addEventListener("click", async () => {
  const btn = $("create-user-btn");
  const statusEl = $("create-user-status");
  const email = $("new-user-email").value.trim();
  const password = $("new-user-password").value;
  const name = $("new-user-name").value.trim();
  const role = $("new-user-role").value;

  if(!email || !password){
    setStatus(statusEl, "ກະລຸນາໃສ່ອີເມວ ແລະ ລະຫັດຜ່ານ", "err");
    return;
  }
  if(password.length < 6){
    setStatus(statusEl, "ລະຫັດຜ່ານຕ້ອງຍາວຢ່າງໜ້ອຍ 6 ຕົວ", "err");
    return;
  }
  if(!confirm(`ສ້າງບັນຊີໃໝ່?\n\nອີເມວ: ${email}\nລະຫັດຜ່ານ: ${password}\nບົດບາດ: ${role === "admin" ? "ຜູ້ດູແລລະບົບ" : "ຜູ້ສຳພາດ"}\n\nຢ່າລືມແຈ້ງອີເມວ ແລະ ລະຫັດຜ່ານນີ້ໃຫ້ເຈົ້າຂອງບັນຊີ`)) return;

  btn.disabled = true;
  setStatus(statusEl, "ກຳລັງສ້າງບັນຊີ...");
  try {
    const idToken = await auth.currentUser.getIdToken();
    const res = await fetch("/api/create-staff", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken, email, password, name, role })
    });
    const data = await res.json().catch(() => ({}));

    if(data.ok){
      logAction("staff_create", `ສ້າງບັນຊີ ${email} (${name || "-"}) ເປັນ${role === "admin" ? "ຜູ້ດູແລລະບົບ" : "ຜູ້ສຳພາດ"}`,
        { targetType: "staff", targetId: data.uid || "", targetLabel: email, details: { role } });
      setStatus(statusEl, `ສ້າງບັນຊີ ${email} ສຳເລັດ — ແຈ້ງລະຫັດຜ່ານໃຫ້ເຈົ້າຂອງບັນຊີໄດ້ເລີຍ`, "ok");
      $("new-user-email").value = "";
      $("new-user-password").value = "";
      $("new-user-name").value = "";
      await loadStaff();
      closeStaffModal();
      setStatus($("staff-list-status"), `ສ້າງບັນຊີ ${email} ສຳເລັດ — ແຈ້ງລະຫັດຜ່ານໃຫ້ເຈົ້າຂອງບັນຊີໄດ້ເລີຍ`, "ok");
    } else {
      setStatus(statusEl, "ສ້າງບໍ່ສຳເລັດ: " + (data.error || res.status), "err");
    }
  } catch (err){
    console.error(err);
    setStatus(statusEl,
      "ເອີ້ນ /api/create-staff ບໍ່ໄດ້ — ໜ້ານີ້ຕ້ອງເປີດຜ່ານເວັບຈິງ (Vercel) ບໍ່ແມ່ນ Live Server", "err");
  } finally {
    btn.disabled = false;
  }
});

/* ==========================================================================
   ໂໝດແກ້ໄຂບັນຊີ
   UID ແລະ ອີເມວ ລ໋ອກໄວ້ (ແກ້ບໍ່ໄດ້ເພາະເປັນຕົວລະບຸຕົວຕົນ)
   ແກ້ໄດ້ສະເພາະ ຊື່ຜູ້ໃຊ້ ແລະ ບົດບາດ
   ========================================================================== */
let editingStaffUid = null;

function startEditStaff(st){
  openStaffModal("edit");
  editingStaffUid = st.uid;

  $("staff-uid").value = st.uid;
  $("staff-uid").readOnly = true;
  $("staff-name").value = st.name || "";
  $("staff-role").value = st.role || "interviewer";

  /* ອີເມວສະແດງໃຫ້ເຫັນສະເພາະຕອນແກ້ໄຂ ແລະ ຖ້າມີເກັບໄວ້ */
  const wrap = $("staff-email-wrap");
  if(st.email){
    $("staff-email").value = st.email;
    wrap.hidden = false;
  } else {
    wrap.hidden = true;
  }

  $("staff-form-head").textContent = `ກຳລັງແກ້ໄຂບັນຊີ: ${st.name || st.uid}`;
  $("staff-form-head").classList.add("staff-editing");
  $("staff-save-btn").textContent = "ບັນທຶກການແກ້ໄຂ";
  $("staff-cancel-btn").hidden = false;

  setStatus($("staff-status"), "ແກ້ໄຂຊື່ ຫຼື ບົດບາດ ແລ້ວກົດ \"ບັນທຶກການແກ້ໄຂ\"");
}

function cancelEditStaff(){
  editingStaffUid = null;

  $("staff-uid").value = "";
  $("staff-uid").readOnly = false;
  $("staff-name").value = "";
  $("staff-email").value = "";
  $("staff-email-wrap").hidden = true;
  $("staff-role").value = "interviewer";

  $("staff-form-head").textContent = "ຫຼື ຜູກບົດບາດໃຫ້ບັນຊີທີ່ມີຢູ່ແລ້ວ (ໃສ່ UID ດ້ວຍມື)";
  $("staff-form-head").classList.remove("staff-editing");
  $("staff-save-btn").textContent = "ບັນທຶກບັນຊີ";
  $("staff-cancel-btn").hidden = true;

  setStatus($("staff-status"), "");
}

$("staff-cancel-btn").addEventListener("click", closeStaffModal);

$("staff-form").addEventListener("submit", async e => {
  e.preventDefault();
  const uid = $("staff-uid").value.trim();
  const name = $("staff-name").value.trim();
  const role = $("staff-role").value;
  if(!uid){
    setStatus($("staff-status"), "ກະລຸນາໃສ່ User UID (ກັອບປີ້ຈາກ Firebase Console → Authentication)", "err");
    return;
  }
  if(uid === auth.currentUser?.uid && role !== "admin"){
    if(!confirm("ນີ້ແມ່ນບັນຊີຂອງທ່ານເອງ — ຖ້າຕັ້ງເປັນຜູ້ສຳພາດ ທ່ານຈະເຂົ້າແຜງຄວບຄຸມນີ້ບໍ່ໄດ້ອີກ ຢືນຢັນບໍ່?")) return;
  }
  try {
    /* merge ເພື່ອບໍ່ໃຫ້ອີເມວທີ່ເກັບໄວ້ຫາຍໄປ */
    const before = staffList.find(x => x.uid === uid);
    await setDoc(doc(db, STAFF_COLLECTION, uid), { role, name }, { merge: true });
    logAction("staff_role", before
        ? `ແກ້ໄຂ ${name || before.email || uid}: ${ROLE_LABEL[before.role] || before.role || "-"} → ${ROLE_LABEL[role]}`
        : `ກຳນົດ ${name || uid} ເປັນ${ROLE_LABEL[role]}`,
      { targetType: "staff", targetId: uid, targetLabel: name || before?.email || "",
        details: { from: before?.role || null, to: role } });
    const wasEditing = !!editingStaffUid;
    await loadStaff();
    closeStaffModal();
    setStatus($("staff-list-status"),
      `${wasEditing ? "ບັນທຶກການແກ້ໄຂ" : "ບັນທຶກ"} ${name || before?.email || uid} ຮຽບຮ້ອຍ — ${ROLE_LABEL[role]}`, "ok");
  } catch (err){
    console.error(err);
    setStatus($("staff-status"), "ບັນທຶກບໍ່ສຳເລັດ: " + err.message, "err");
  }
});

$("denied-logout").addEventListener("click", logoutWithLog);


/* ==========================================================================
   ເບິ່ງຮູບຜູ້ສະໝັກຂະໜາດເຕັມ
   ========================================================================== */
function openPhotoLightbox(url){
  const box = $("photo-lightbox");
  $("photo-lightbox-img").src = url;
  box.hidden = false;
  document.body.style.overflow = "hidden";
}

function closePhotoLightbox(){
  const box = $("photo-lightbox");
  box.hidden = true;
  $("photo-lightbox-img").src = "";
  document.body.style.overflow = "";
}

$("photo-lightbox").addEventListener("click", closePhotoLightbox);
document.addEventListener("keydown", e => {
  if(e.key === "Escape" && !$("photo-lightbox").hidden) closePhotoLightbox();
});