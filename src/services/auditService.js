// src/services/auditService.js
import { db } from "../firebase/config";
import { collection, addDoc, limit, onSnapshot, orderBy, query, serverTimestamp, where } from "firebase/firestore";

/** Live list of the newest audit entries (admins only, firestore.rules). */
export const subscribeToRecentAuditLogs = (max, onData, onError) =>
  onSnapshot(
    query(collection(db, "audit_logs"), orderBy("timestamp", "desc"), limit(max)),
    (snap) => onData(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
    (error) => onError?.(error)
  );

/** Live entries for one action, unsorted (an equality filter needs no index). */
export const subscribeToAuditLogsByAction = (action, onData, onError) =>
  onSnapshot(
    query(collection(db, "audit_logs"), where("action", "==", action)),
    (snap) => onData(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
    (error) => onError?.(error)
  );

/**
 * Log all administrative actions to the audit_logs collection.
 */
export const logAdminAction = async (adminUser, action, affectedUser = "N/A", details = "") => {
  try {
    await addDoc(collection(db, "audit_logs"), {
      adminName: adminUser?.displayName || adminUser?.email || "Admin",
      adminEmail: adminUser?.email || "unknown@redcross.ph",
      action,
      affectedUser,
      details,
      timestamp: serverTimestamp(),
    });
  } catch (error) {
    console.error("Failed to log audit entry:", error);
  }
};