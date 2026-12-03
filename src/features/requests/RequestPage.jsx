import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { LuArrowLeft } from "react-icons/lu";
import { subscribeToRequest } from "../../services/firestore/requestService";
import { useUserProfiles } from "../../hooks/useDocsById";
import BloodRequestDetail from "./BloodRequestDetail";

/**
 * /blood-requests/:requestId — one blood request on its own page. Live, so
 * changes from the app (a cancellation request) or another admin show at
 * once. "All blood requests" returns to the list with its filters.
 */
export default function RequestPage() {
  const { requestId } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const [request, setRequest] = useState(undefined); // undefined: loading, null: not found
  const [error, setError] = useState("");

  useEffect(
    () =>
      subscribeToRequest(
        requestId,
        (data) => {
          setRequest(data);
          setError("");
        },
        (err) => {
          console.error("Error loading blood request:", err);
          setError("Could not load this blood request. Check your connection and admin access.");
          setRequest(null);
        }
      ),
    [requestId]
  );

  const requesterId = request?.requesterId || request?.userId;
  const profiles = useUserProfiles(requesterId ? [requesterId] : []);
  const backTo = `/blood-requests${location.state?.from || ""}`;

  if (request === undefined) {
    return <p className="py-16 text-center text-sm text-gray-500">Loading the blood request...</p>;
  }
  if (!request) {
    return (
      <div className="mx-auto max-w-md space-y-4 py-16 text-center">
        <p className="text-lg font-bold text-gray-900">{error ? "This request could not be loaded" : "This request no longer exists"}</p>
        <p className="text-sm text-gray-600">{error || "It may have been deleted. Go back to the list to find another request."}</p>
        <Link to={backTo} className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#D91E2A] hover:underline">
          <LuArrowLeft size={16} /> All blood requests
        </Link>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-7xl">
      <BloodRequestDetail
        key={request.id}
        request={request}
        requester={profiles[requesterId] || null}
        backTo={backTo}
        onBack={() => navigate(backTo)}
      />
    </div>
  );
}
