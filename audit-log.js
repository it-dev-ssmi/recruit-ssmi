/* ==========================================================================
   AUDIT LOG — ບັນທຶກວ່າໃຜເຮັດຫຍັງໃນລະບົບ (ໃຊ້ຮ່ວມກັນທັງ admin.js ແລະ interview.js)
   ເກັບຢູ່ Firestore collection "auditLogs"
     - firestore.rules ບັງຄັບວ່າ actorUid / actorEmail ຕ້ອງເປັນຄົນທີ່ລ໋ອກອິນຈິງ
     - ແກ້ໄຂ ຫຼື ລຶບ log ບໍ່ໄດ້ (ແມ່ນແຕ່ admin) / ອ່ານໄດ້ສະເພາະ admin
   ========================================================================== */
import {
  collection, addDoc, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js";

export const AUDIT_COLLECTION = "auditLogs";

/* ປະເພດການກະທຳ — ໃຊ້ສະແດງປ້າຍ ແລະ ຕົວກອງໃນແທັບ "ບັນທຶກລະບົບ" */
export const AUDIT_ACTIONS = {
  login:             { label: "ເຂົ້າສູ່ລະບົບ",            group: "auth" },
  logout:            { label: "ອອກຈາກລະບົບ",            group: "auth" },
  eval_save:         { label: "ໃຫ້ຄະແນນສຳພາດ",          group: "eval" },
  eval_cancel:       { label: "ຍົກເລີກການໃຫ້ຄະແນນ",      group: "eval" },
  app_status:        { label: "ປ່ຽນສະຖານະໃບສະໝັກ",      group: "app" },
  app_condition:     { label: "ເງື່ອນໄຂອົງກອນ (HR)",     group: "app" },
  app_archive:       { label: "ຍົກເລີກໃບສະໝັກ",         group: "app" },
  app_restore:       { label: "ກູ້ຄືນໃບສະໝັກ",          group: "app" },
  queue_update:      { label: "ຈັດຄິວສຳພາດ",            group: "queue" },
  queue_interviewed: { label: "ໝາຍສຳພາດແລ້ວ",          group: "queue" },
  queue_export:      { label: "Export ຕາຕະລາງສຳພາດ",     group: "queue" },
  staff_create:      { label: "ສ້າງບັນຊີຜູ້ໃຊ້",          group: "staff" },
  staff_role:        { label: "ກຳນົດ/ແກ້ໄຂບົດບາດ",       group: "staff" },
  staff_remove:      { label: "ລຶບບົດບາດຜູ້ໃຊ້",          group: "staff" },
  dept_save:         { label: "ບັນທຶກພະແນກ",            group: "setup" },
  dept_delete:       { label: "ລຶບພະແນກ",               group: "setup" },
  dept_reorder:      { label: "ຈັດລຳດັບພະແນກ",          group: "setup" },
  branch_save:       { label: "ບັນທຶກສາຂາ",             group: "setup" },
  branch_delete:     { label: "ລຶບສາຂາ",                group: "setup" },
  branch_reorder:    { label: "ຈັດລຳດັບສາຂາ",           group: "setup" },
  settings_notify:   { label: "ຕັ້ງຄ່າອີເມວແຈ້ງເຕືອນ",     group: "settings" },
  settings_form:     { label: "ແກ້ໄຂຟອມສະໝັກ",         group: "settings" },
  settings_criteria: { label: "ແກ້ໄຂຫົວຂໍ້ຄະແນນ",        group: "settings" },
  notify_test:       { label: "ສົ່ງອີເມວທົດສອບ",         group: "settings" }
};

export const AUDIT_GROUPS = {
  auth:     "ເຂົ້າ / ອອກລະບົບ",
  eval:     "ໃຫ້ຄະແນນສຳພາດ",
  app:      "ໃບສະໝັກ",
  queue:    "ຄິວສຳພາດ",
  staff:    "ບັນຊີຜູ້ໃຊ້",
  setup:    "ພະແນກ / ສາຂາ",
  settings: "ຕັ້ງຄ່າລະບົບ"
};

let _db = null, _auth = null, _page = "";
let _loginIntent = null;

export function initAudit(db, auth, page){
  _db = db; _auth = auth; _page = page;
}

/* ເອີ້ນກ່ອນກົດລ໋ອກອິນ — ເພື່ອແຍກ "ລ໋ອກອິນໃໝ່" ອອກຈາກ "ເປີດໜ້າຄືນດ້ວຍ session ເກົ່າ" */
export function markLoginIntent(method){ _loginIntent = method; }
export function consumeLoginIntent(){ const m = _loginIntent; _loginIntent = null; return m; }

/* ບັນທຶກ 1 ລາຍການ — ບໍ່ throw (ຖ້າບັນທຶກ log ບໍ່ໄດ້ ກໍ່ບໍ່ໃຫ້ກະທົບງານຫຼັກ) */
export async function logAction(action, summary, extra = {}){
  try {
    const u = _auth?.currentUser;
    if(!_db || !u) return;
    const details = extra.details === undefined ? null
      : JSON.parse(JSON.stringify(extra.details));   // ຕັດ undefined ອອກ (Firestore ບໍ່ຮັບ)
    await addDoc(collection(_db, AUDIT_COLLECTION), {
      action: String(action).slice(0, 50),
      summary: String(summary || "").slice(0, 500),
      targetType: String(extra.targetType || "").slice(0, 40),
      targetId: String(extra.targetId || "").slice(0, 120),
      targetLabel: String(extra.targetLabel || "").slice(0, 200),
      details,
      actorUid: u.uid,
      actorEmail: u.email || "",
      actorName: String(extra.actorName || "").slice(0, 120),
      page: _page,
      at: serverTimestamp()
    });
  } catch (err){
    console.warn("ບັນທຶກ log ບໍ່ສຳເລັດ:", err);
  }
}
