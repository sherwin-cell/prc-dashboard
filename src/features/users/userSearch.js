// Search on the Registered Users page (client-side, over the loaded users).

/** Fields matched by the search box, Member ID (BC-YYYY-000001) included. */
export const USER_SEARCH_FIELDS = ["memberId", "fullName", "name", "email", "uid", "phoneNumber"];

export function userMatchesSearch(user, search) {
  const term = String(search ?? "").toLowerCase().trim();
  if (!term) return true;
  return USER_SEARCH_FIELDS.some((field) =>
    String(user?.[field] ?? "").toLowerCase().includes(term)
  );
}

/** Member ID as shown to PRC; read-only, assigned by the backend. */
export const memberIdLabel = (user) =>
  typeof user?.memberId === "string" && user.memberId.trim() ? user.memberId : "Not assigned yet";
