#!/usr/bin/env node
// Seeds the LOCAL Firebase emulators with fictional test data for the admin
// portal: one PRC admin account plus requests, offers and donors covering the
// main review states. Run with the emulators already started
// (`npm run emulators`), then `npm run seed:emulator`.
//
// Safety: it talks only to emulator hosts on this computer and only to a
// demo-* project (which never reaches real Firebase), and it refuses
// anything else. It first CLEARS that emulator project's data, so the result
// is the same every time. It never reads .env or any credentials.

const PROJECT = process.env.EMULATOR_PROJECT_ID || "demo-blood-connect";
const AUTH_HOST = process.env.EMULATOR_AUTH_HOST || "127.0.0.1:9099";
const FIRESTORE_HOST = process.env.EMULATOR_FIRESTORE_HOST || "127.0.0.1:8080";

// Emulator-only sign-in for the seeded admin (nothing real uses it).
export const ADMIN_EMAIL = "admin@blood-connect.test";
export const ADMIN_PASSWORD = "emulator-only-123";

const LOCAL = /^(127\.0\.0\.1|localhost|\[::1\]):\d{1,5}$/;

function refuse(message) {
  console.error(`Refusing to seed: ${message}`);
  process.exit(1);
}

if (!/^demo-[a-z0-9-]+$/.test(PROJECT)) refuse(`project "${PROJECT}" must start with "demo-".`);
for (const [name, host] of [["auth", AUTH_HOST], ["firestore", FIRESTORE_HOST]]) {
  if (!LOCAL.test(host)) refuse(`the ${name} emulator host "${host}" is not on this computer.`);
}

const FS = `http://${FIRESTORE_HOST}/v1/projects/${PROJECT}/databases/(default)/documents`;
const AUTH = `http://${AUTH_HOST}/identitytoolkit.googleapis.com/v1`;

async function call(url, { method = "GET", body, headers = {} } = {}) {
  let response;
  try {
    response = await fetch(url, {
      method,
      headers: { "Content-Type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    refuse(`could not reach ${new URL(url).host}. Start the emulators first: npm run emulators`);
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${method} ${url} -> ${response.status} ${JSON.stringify(data)}`);
  return data;
}

// --- Firestore REST value encoding -----------------------------------------
function encode(value) {
  if (value === null || value === undefined) return { nullValue: null };
  if (value instanceof Date) return { timestampValue: value.toISOString() };
  if (typeof value === "boolean") return { booleanValue: value };
  if (typeof value === "number") {
    return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  }
  if (typeof value === "string") return { stringValue: value };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encode) } };
  return { mapValue: { fields: encodeFields(value) } };
}
const encodeFields = (object) =>
  Object.fromEntries(Object.entries(object).map(([key, value]) => [key, encode(value)]));

// "Bearer owner" is the emulator's admin token: it bypasses security rules.
const setDoc = (path, data) =>
  call(`${FS}/${path}`, {
    method: "PATCH",
    headers: { Authorization: "Bearer owner" },
    body: { fields: encodeFields(data) },
  });

// --- Fictional data ---------------------------------------------------------
const now = new Date();
const daysAgo = (days, hours = 0) => new Date(now.getTime() - (days * 24 + hours) * 3600_000);
const daysAhead = (days) => new Date(now.getTime() + days * 24 * 3600_000);
const ymd = (date) => date.toISOString().slice(0, 10);

const HOSPITAL = "Sorsogon Provincial Hospital";
const PICKUP = "Claim at the PRC Sorsogon Chapter blood bank before 5 PM. Bring a valid ID.";

function requestDoc(requesterId, extra) {
  return {
    requesterId,
    userId: requesterId,
    patientName: "Demo Patient",
    patientAge: 45,
    patientSex: "Female",
    hospitalName: HOSPITAL,
    component: "Packed RBC",
    urgency: "Normal",
    clinicalDiagnosis: "Test data (emulator)",
    contactNumber: "09000000000",
    relationship: "Relative",
    neededByDate: daysAhead(3),
    createdAt: daysAgo(2),
    updatedAt: daysAgo(1),
    ...extra,
  };
}

const summaryOf = (id, request, outstandingUnits) => ({
  requestId: id,
  bloodType: request.bloodType,
  component: request.component,
  unitsRequired: request.unitsRequired,
  outstandingUnits,
  urgency: request.urgency,
  hospitalName: request.hospitalName,
  neededByDate: request.neededByDate,
  status: request.status,
  createdAt: request.createdAt,
  updatedAt: request.updatedAt,
});

const offer = (donorId, bloodType, status, extra = {}) => ({
  donorId,
  donorBloodType: bloodType,
  status,
  createdAt: daysAgo(1, 3),
  updatedAt: daysAgo(1),
  ...extra,
});

async function main() {
  console.log(`Seeding emulator project ${PROJECT} (auth ${AUTH_HOST}, firestore ${FIRESTORE_HOST})`);

  // Start clean: emulator-only reset endpoints.
  await call(`http://${FIRESTORE_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, {
    method: "DELETE",
  });
  await call(`http://${AUTH_HOST}/emulator/v1/projects/${PROJECT}/accounts`, { method: "DELETE" });

  const { localId: adminUid } = await call(`${AUTH}/accounts:signUp?key=demo-api-key`, {
    method: "POST",
    body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD, displayName: "Demo PRC Admin", returnSecureToken: true },
  });

  await setDoc(`users/${adminUid}`, {
    fullName: "Demo PRC Admin",
    email: ADMIN_EMAIL,
    role: "admin",
    createdAt: daysAgo(30),
  });
  await setDoc("users/demo-requester", {
    fullName: "Demo Requester",
    email: "requester@blood-connect.test",
    role: "user",
    createdAt: daysAgo(10),
  });

  const donors = [
    ["demo-donor-1", "Demo Donor One", "O+", { donorCode: "DNR-0001", lastDonationDate: ymd(daysAgo(120)) }],
    ["demo-donor-2", "Demo Donor Two", "O+", { donorCode: "DNR-0002" }],
    ["demo-donor-3", "Demo Donor Three", "B+", { donorCode: "DNR-0003" }],
  ];
  for (const [id, fullName, bloodType, extra] of donors) {
    await setDoc(`donors/${id}`, {
      userId: id,
      fullName,
      bloodType,
      donorStatus: "approved",
      applicationStatus: "approved",
      isDonor: true,
      donorActivationStatus: "active",
      activatedAt: daysAgo(60),
      isAvailableForDonation: true,
      donationAvailabilityStatus: "available",
      nextEligibleDonationDate: ymd(daysAgo(1)),
      createdAt: daysAgo(60),
      ...extra,
    });
  }
  await setDoc("donors/demo-applicant", {
    userId: "demo-applicant",
    fullName: "Demo Applicant",
    declaredBloodType: "A+",
    donorStatus: "pending",
    isDonor: false,
    createdAt: daysAgo(1),
  });
  // Walk-in donor with screening and collection done: ready for activation.
  // No settings/donation is seeded, so the 3-month fallback (awaiting PRC
  // confirmation) shows until an admin saves the interval in Settings.
  await setDoc("donors/demo-walkin", {
    userId: "demo-walkin",
    fullName: "Demo Walk-in Donor",
    bloodType: "A+",
    donorStatus: "approved",
    applicationStatus: "approved",
    isDonor: false,
    appointmentStatus: "completed",
    screeningStatus: "completed",
    screening: { result: "eligible" },
    collectionStatus: "completed",
    collection: { status: "completed", date: ymd(daysAgo(2)), bagNumber: "DEMO-0001" },
    createdAt: daysAgo(7),
  });
  await setDoc("counters/donorCodes", { last: 3 });

  // 1. Pending review.
  await setDoc(
    "blood_requests/demo-pending",
    requestDoc("demo-requester", { status: "pending", bloodType: "A+", unitsRequired: 2, urgency: "Urgent" })
  );

  // 2. Open, 3 units needed, PRC stock reserves 2: one donor still needed;
  //    one confirmed offer (covers it) and one waiting for PRC.
  const stockNotice = {
    reservedUnits: 2,
    pickupInstructions: PICKUP,
    notifiedAt: daysAgo(1, 2),
    notifiedBy: adminUid,
    approvedRequest: false,
  };
  const stocked = requestDoc("demo-requester", {
    status: "active",
    bloodType: "O+",
    unitsRequired: 3,
    reviewedAt: daysAgo(2),
    reviewedBy: adminUid,
    prcStock: { ...stockNotice, noticeCount: 1, chatMessageSent: false },
    prcStockNotices: [stockNotice],
  });
  await setDoc("blood_requests/demo-prc-stock", stocked);
  await setDoc("request_summaries/demo-prc-stock", summaryOf("demo-prc-stock", stocked, 1));
  await setDoc(
    "blood_requests/demo-prc-stock/offers/demo-donor-1",
    offer("demo-donor-1", "O+", "pending")
  );
  await setDoc(
    "blood_requests/demo-prc-stock/offers/demo-donor-2",
    offer("demo-donor-2", "O+", "pending")
  );

  // 3. Open, no PRC stock, two units, no offers yet.
  const open = requestDoc("demo-requester", {
    status: "active",
    bloodType: "B+",
    unitsRequired: 2,
    reviewedAt: daysAgo(1),
    reviewedBy: adminUid,
  });
  await setDoc("blood_requests/demo-open", open);
  await setDoc("request_summaries/demo-open", summaryOf("demo-open", open, 2));

  // 4. Matched: one unit, one confirmed donor with an anonymous code.
  const matched = requestDoc("demo-requester", {
    status: "matched",
    bloodType: "B+",
    unitsRequired: 1,
    reviewedAt: daysAgo(3),
    reviewedBy: adminUid,
    matchedDonorCodes: ["DNR-0003"],
  });
  await setDoc("blood_requests/demo-matched", matched);
  await setDoc("request_summaries/demo-matched", summaryOf("demo-matched", matched, 1));
  await setDoc(
    "blood_requests/demo-matched/offers/demo-donor-3",
    offer("demo-donor-3", "B+", "approved", { donorCode: "DNR-0003", confirmedAt: daysAgo(1) })
  );

  // 6-9. Cancellation requests waiting for PRC (X2).
  const cancellationRequest = (reason) => ({
    reason,
    requestedAt: daysAgo(0, 3),
    requestedBy: "demo-requester",
    status: "pending",
  });
  // 6. Confirmed donor + PRC stock: PRC approves (closes the offers).
  const toApprove = requestDoc("demo-requester", {
    status: "matched",
    bloodType: "O+",
    unitsRequired: 3,
    reviewedAt: daysAgo(2),
    reviewedBy: adminUid,
    matchedDonorCodes: ["DNR-0001"],
    prcStock: { ...stockNotice, noticeCount: 1, chatMessageSent: false },
    prcStockNotices: [stockNotice],
    cancellationRequest: cancellationRequest(
      "The patient's condition has changed and the request is no longer needed."
    ),
  });
  await setDoc("blood_requests/demo-cancel-approve", toApprove);
  await setDoc("request_summaries/demo-cancel-approve", summaryOf("demo-cancel-approve", toApprove, 1));
  await setDoc(
    "blood_requests/demo-cancel-approve/offers/demo-donor-1",
    offer("demo-donor-1", "O+", "approved", { donorCode: "DNR-0001", approvedAt: daysAgo(1), approvedBy: adminUid })
  );
  await setDoc("blood_requests/demo-cancel-approve/offers/demo-donor-2", offer("demo-donor-2", "O+", "pending"));

  // 7. PRC stock only: PRC keeps it open (declines the cancellation).
  const toDecline = requestDoc("demo-requester", {
    status: "active",
    bloodType: "B+",
    unitsRequired: 2,
    reviewedAt: daysAgo(1),
    reviewedBy: adminUid,
    prcStock: { ...stockNotice, reservedUnits: 2, noticeCount: 1, chatMessageSent: false },
    prcStockNotices: [{ ...stockNotice, reservedUnits: 2 }],
    cancellationRequest: cancellationRequest("Found a donor outside Blood-Connect."),
  });
  await setDoc("blood_requests/demo-cancel-decline", toDecline);
  await setDoc("request_summaries/demo-cancel-decline", summaryOf("demo-cancel-decline", toDecline, 0));

  // 8-9. Many open offers: within the one-step limit, and above it.
  for (const [id, count] of [["demo-cancel-many", 120], ["demo-cancel-too-many", 451]]) {
    const many = requestDoc("demo-requester", {
      status: "matched",
      bloodType: "A+",
      unitsRequired: 1,
      reviewedAt: daysAgo(1),
      reviewedBy: adminUid,
      matchedDonorCodes: ["DNR-0002"],
      cancellationRequest: cancellationRequest(`Duplicate request (${count} open offers test data).`),
    });
    await setDoc(`blood_requests/${id}`, many);
    await setDoc(`request_summaries/${id}`, summaryOf(id, many, 1));
    for (let i = 0; i < count; i++) {
      await setDoc(`blood_requests/${id}/offers/bulk-${i}`, offer(`bulk-donor-${i}`, "A+", "pending"));
    }
  }

  // 5. Fulfilled.
  await setDoc(
    "blood_requests/demo-fulfilled",
    requestDoc("demo-requester", {
      status: "fulfilled",
      bloodType: "AB+",
      unitsRequired: 1,
      createdAt: daysAgo(9),
      fulfilledAt: daysAgo(6),
    })
  );

  // 10-11. Step 4: blood ready for pickup past its 12-hour window, and a
  // request PRC completed with fewer units released than requested. Each
  // history (fulfillmentLog) replays to exactly the stored counts.
  const entry = (id, type, at, extra = {}) => ({
    id, type, at, by: adminUid, fromStock: 0, donorUnits: [], collections: [], ...extra,
  });
  const readyAt = daysAgo(0, 14);
  const overdue = requestDoc("demo-requester", {
    status: "ready_for_pickup",
    bloodType: "O-",
    unitsRequired: 2,
    reviewedAt: daysAgo(2),
    reviewedBy: adminUid,
    prcStock: { ...stockNotice, reservedUnits: 1, noticeCount: 1, chatMessageSent: false },
    prcStockNotices: [{ ...stockNotice, reservedUnits: 1 }],
    pickup: { fromStock: 1, instructions: PICKUP, windowHours: 12, readyAt, readyBy: adminUid },
    fulfillment: { releasedFromStock: 0, releasedFromDonors: 0 },
    fulfillmentRevision: 1,
    fulfillmentLog: [entry("seed-ready-1", "ready", readyAt, { fromStock: 1, instructions: PICKUP })],
  });
  await setDoc("blood_requests/demo-ready-overdue", overdue);
  await setDoc("request_summaries/demo-ready-overdue", { ...summaryOf("demo-ready-overdue", overdue, 1), acceptingOffers: true });

  const partial = requestDoc("demo-requester", {
    status: "fulfilled",
    bloodType: "A-",
    unitsRequired: 3,
    createdAt: daysAgo(5),
    reviewedAt: daysAgo(5),
    reviewedBy: adminUid,
    prcStock: { ...stockNotice, reservedUnits: 0, noticeCount: 1, chatMessageSent: false },
    prcStockNotices: [{ ...stockNotice, reservedUnits: 2 }],
    fulfillment: { releasedFromStock: 2, releasedFromDonors: 0 },
    fulfillmentRevision: 3,
    fulfillmentLog: [
      entry("seed-p-ready", "ready", daysAgo(3), { fromStock: 2, instructions: PICKUP }),
      entry("seed-p-released", "released", daysAgo(3, -2), { fromStock: 2, completes: false }),
      entry("seed-p-closed", "cleared_on_completion", daysAgo(2), { fromReadyStock: 0 }),
    ],
    fulfilledAt: daysAgo(2),
    fulfilledBy: adminUid,
  });
  await setDoc("blood_requests/demo-partial", partial);
  await setDoc("request_summaries/demo-partial", { ...summaryOf("demo-partial", partial, 0), acceptingOffers: false });

  console.log("Done. Sign in to `npm run dev:emulator` with:");
  console.log(`  email:    ${ADMIN_EMAIL}`);
  console.log(`  password: ${ADMIN_PASSWORD}`);
  console.log(`Emulator UI: http://127.0.0.1:4000 (project ${PROJECT})`);
}

main().catch((error) => {
  console.error(error.message || error);
  process.exit(1);
});
