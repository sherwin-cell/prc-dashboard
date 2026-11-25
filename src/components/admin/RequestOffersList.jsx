import { useEffect, useState } from "react";
import { useAuth } from "../../context/useAuth";
import { useDocsById } from "../../hooks/useDocsById";
import { useDonationSettings } from "../../hooks/useDonationSettings";
import MarkDonatedForm from "./MarkDonatedForm";
import { sourceLabel } from "../../services/firestore/donationInterval";
import {
  reconcileMatchedStatus,
  subscribeToRequestOffers,
  updateOfferStatus,
} from "../../services/firestore/requestService";
import { quantities } from "../../services/firestore/fulfillment";
import {
  OfferStatus,
  RequestStatus,
  isOfferConfirmed,
  isOfferPending,
  isRequestOpen,
  offerStatusClasses,
  offerStatusLabel,
} from "../../constants/statuses";

// Active offers first, then finished ones, newest first within each group.
const rank = (status) =>
  isOfferPending(status) ? 0 : isOfferConfirmed(status) ? 1 : status === OfferStatus.donated ? 2 : 3;
const millis = (ts) => (ts?.toMillis ? ts.toMillis() : 0);

// Offers never store the donor's identity (the requester can read them and
// donors stay anonymous; see offerIdentityFields() in firestore.rules), so
// PRC reads it from donors/{donorId}. Offers made before that change may
// still carry donorName/donorContact; those are used only as a fallback.
const text = (value) => (value == null ? "" : String(value).trim());

function offerDonorName(offer, donor) {
  return text(donor?.fullName) || text(donor?.name) || text(offer?.donorName) || "Unnamed donor";
}

function offerDonorContact(offer, donor) {
  for (const key of ["mobileNo", "phoneNumber", "contactNumber", "telephone"]) {
    const value = text(donor?.[key]);
    if (value) return value;
  }
  return text(offer?.donorContact) || "N/A";
}

// `request` is the live blood_requests document (with its id).
const RequestOffersList = ({ request }) => {
  const requestId = request.id;
  const requestStatus = request.status;
  const { currentUser } = useAuth();
  const [offers, setOffers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [busyId, setBusyId] = useState("");
  const [notice, setNotice] = useState("");
  const [donatingId, setDonatingId] = useState(""); // offer whose donation is being recorded
  const donors = useDocsById("donors", offers.map((offer) => offer.donorId));
  const { settings } = useDonationSettings();

  useEffect(() => {
    return subscribeToRequestOffers(
      requestId,
      (items) => {
        setOffers(items);
        setLoadError("");
        setLoading(false);
      },
      (error) => {
        console.error("Error listening to offers:", error);
        setLoadError("Unable to load donor offers. Check Firestore permissions and refresh.");
        setLoading(false);
      }
    );
  }, [requestId]);

  const handleUpdateOfferStatus = async (offer, newStatus, options) => {
    setBusyId(offer.id);
    setActionError("");
    setNotice("");
    const result = await updateOfferStatus(requestId, offer.id, newStatus, currentUser, options);
    if (!result.success) setActionError(result.error || "Could not update the offer.");
    else if (newStatus === OfferStatus.donated) {
      setDonatingId("");
      setNotice("Donation recorded. The donor is on interval until their next eligible date.");
    } else if (result.match?.changed && result.match.status === RequestStatus.matched) {
      setNotice("Confirmed donors now cover every unit needed. The request is marked Donor matched and no longer takes new offers.");
    } else if (result.match && !result.match.success) {
      setActionError(`Offer saved, but the request status could not be updated: ${result.match.error}`);
    }
    setBusyId("");
  };

  const handleReopen = async () => {
    setBusyId("reopen");
    setActionError("");
    setNotice("");
    const result = await reconcileMatchedStatus(requestId, currentUser);
    if (!result.success) setActionError(result.error || "Could not reopen the request.");
    else if (result.changed) setNotice("The request is open to donors again and accepts new offers.");
    setBusyId("");
  };

  if (loading) {
    return <div className="text-xs text-gray-500 py-2">Loading donor offers...</div>;
  }

  if (loadError) {
    return <div role="alert" className="text-xs text-rose-700 bg-rose-50 rounded-lg p-3">{loadError}</div>;
  }

  const requestOpen = isRequestOpen(requestStatus);
  const canRecordDonation = requestOpen || requestStatus === RequestStatus.fulfilled;
  const sorted = [...offers].sort(
    (a, b) => rank(a.status) - rank(b.status) || millis(b.createdAt) - millis(a.createdAt)
  );
  const activeCount = offers.filter((o) => isOfferPending(o.status) || isOfferConfirmed(o.status)).length;
  // Step 4 accounting (fulfillment.js): donors cover the outstanding units
  // (N - reserved stock - released). Coverage = confirmed donors + collected
  // offers PRC has not assessed (1 expected each) + allocated donor units
  // not released yet. Unallocated and unusable units count nowhere.
  const q = quantities(request, offers);
  const unitsNeeded = q.N;
  const reserved = q.S;
  const outstanding = q.outstanding;
  const covered = q.coverage;
  // A confirmed donor withdrew (or a collection was unusable) after matching.
  const matchedButShort = requestStatus === RequestStatus.matched && q.stillNeeded > 0;

  return (
    <div className="space-y-3">
      <h4 className="text-xs font-bold uppercase tracking-wider text-gray-700">
        Donor Offers ({activeCount} active / {offers.length} total)
      </h4>

      <p className="text-xs text-gray-600" data-testid="offer-coverage">
        {outstanding === 0 && q.released > 0 ? (
          <>
            Released and reserved PRC units cover all {unitsNeeded} unit{unitsNeeded === 1 ? "" : "s"}; no donors are needed.
          </>
        ) : outstanding === 0 ? (
          <>PRC stock covers all {unitsNeeded} unit{unitsNeeded === 1 ? "" : "s"} needed; no donors are needed.</>
        ) : (
          <>
            Donors cover <span className="font-bold text-gray-900 tabular-nums">{Math.min(covered, outstanding)}</span> of{" "}
            <span className="font-bold text-gray-900 tabular-nums">{outstanding}</span> outstanding unit{outstanding === 1 ? "" : "s"}
            {reserved > 0 || q.released > 0
              ? ` (${unitsNeeded} needed${reserved > 0 ? `, ${reserved} reserved from PRC stock` : ""}${q.released > 0 ? `, ${q.released} already released` : ""}).`
              : "."}
            {requestOpen && requestStatus !== RequestStatus.matched && covered < outstanding &&
              " The request is marked Donor matched automatically once every outstanding unit is covered."}
          </>
        )}
      </p>

      {matchedButShort && (
        <div role="alert" className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg p-3">
          <span>
            Donors no longer cover every outstanding unit (a confirmed donor withdrew or a collection was not usable), so this
            matched request is short and hidden from donors in the app.
          </span>
          <button
            disabled={!!busyId}
            onClick={handleReopen}
            className="shrink-0 px-3 py-1 font-semibold text-white bg-amber-600 hover:bg-amber-700 rounded-lg disabled:opacity-50"
          >
            {busyId === "reopen" ? "Reopening..." : "Reopen to donors"}
          </button>
        </div>
      )}

      {notice && (
        <div role="status" className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg p-3">
          {notice}
        </div>
      )}

      {actionError && (
        <div role="alert" className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg p-3">
          {actionError}
        </div>
      )}

      {offers.length === 0 ? (
        <div className="text-xs text-gray-400 italic py-2">No donor offers received yet.</div>
      ) : (
        <div className="grid gap-3">
          {sorted.map((offer) => {
            const pending = isOfferPending(offer.status);
            const confirmed = isOfferConfirmed(offer.status);
            const inactive = !pending && !confirmed;
            const busy = busyId === offer.id;

            return (
              <div
                key={offer.id}
                // Always stacked: this list sits in the narrow request
                // inspector, where a side-by-side row pushed the buttons
                // past the card edge on wide screens.
                className={`p-3 rounded-xl border flex flex-col gap-3 ${
                  inactive ? "bg-gray-50/60 border-gray-100 opacity-70" : "bg-gray-50 border-gray-200"
                }`}
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`font-bold text-sm text-gray-900 ${offer.status === OfferStatus.withdrawn ? "line-through" : ""}`}>
                      {offerDonorName(offer, donors[offer.donorId])}
                    </span>
                    {offer.donorCode && (
                      <span
                        className="px-2 py-0.5 bg-emerald-50 text-emerald-700 text-[10px] font-bold font-mono rounded-full"
                        title="Anonymised code shown to the requester"
                      >
                        {offer.donorCode}
                      </span>
                    )}
                    {offer.donorBloodType && (
                      <span className="px-2 py-0.5 bg-red-100 text-[#D32F2F] text-[10px] font-bold rounded-full">
                        {offer.donorBloodType}
                      </span>
                    )}
                    <span className={`px-2 py-0.5 text-[10px] font-bold rounded-full uppercase ${offerStatusClasses(offer.status)}`}>
                      {offerStatusLabel(offer.status, offer.rejectionReason)}
                    </span>
                  </div>
                  <p className="text-xs text-gray-600">
                    Contact: <span className="font-medium text-gray-800">{offerDonorContact(offer, donors[offer.donorId])}</span>
                  </p>
                  {offer.status === OfferStatus.withdrawn && (
                    <p className="text-[11px] text-gray-500">The donor withdrew this offer. No action needed.</p>
                  )}
                  {offer.status === OfferStatus.donated && offer.donatedOn && (
                    // This donation's own record: what was applied when PRC recorded it.
                    <p className="text-[11px] text-gray-600" data-testid="donation-record">
                      Donated on <span className="font-semibold">{offer.donatedOn}</span>
                      {offer.intervalAppliedMonths && (
                        <>
                          {" "}· interval {offer.intervalAppliedMonths} month(s), {sourceLabel(offer.intervalSource)}
                          {" "}· next eligible {offer.nextEligibleDonationDate}
                        </>
                      )}
                    </p>
                  )}
                </div>

                {donatingId === offer.id && (
                  <MarkDonatedForm
                    offer={offer}
                    donor={donors[offer.donorId]}
                    settings={settings}
                    busy={busy}
                    onCancel={() => setDonatingId("")}
                    onConfirm={(donatedOn) => handleUpdateOfferStatus(offer, OfferStatus.donated, { donatedOn })}
                  />
                )}

                <div className="flex flex-wrap gap-2 w-full empty:hidden">
                  {pending && (
                    <>
                      <button
                        disabled={!!busyId}
                        onClick={() => handleUpdateOfferStatus(offer, OfferStatus.rejected)}
                        className="flex-1 whitespace-nowrap px-3 py-1.5 text-xs font-semibold text-rose-700 border border-rose-200 hover:bg-rose-50 rounded-lg transition-colors disabled:opacity-50"
                      >
                        Decline
                      </button>
                      {requestOpen && (
                        <button
                          disabled={!!busyId}
                          onClick={() => handleUpdateOfferStatus(offer, OfferStatus.approved)}
                          className="flex-1 whitespace-nowrap px-3 py-1.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg transition-colors disabled:opacity-50"
                        >
                          {busy ? "Saving..." : "Confirm Match"}
                        </button>
                      )}
                    </>
                  )}
                  {confirmed && canRecordDonation && donatingId !== offer.id && (
                    <button
                      disabled={!!busyId}
                      onClick={() => {
                        setActionError("");
                        setDonatingId(offer.id);
                      }}
                      className="flex-1 whitespace-nowrap px-3 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors disabled:opacity-50"
                    >
                      Mark Donated…
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default RequestOffersList;
