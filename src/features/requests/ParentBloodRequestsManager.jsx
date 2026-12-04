import { useEffect, useMemo, useState } from "react";
import { Navigate, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { collection, onSnapshot, orderBy, query } from "firebase/firestore";
import { db } from "../../firebase/config";
import BloodRequestsPage from "./BloodRequestsPage";
import RequestKpis from "./RequestKpis";
import {
  QUEUE_TABS,
  matchesSearch,
  municipalityOf,
  queueTabOf,
  requestKpis,
  showsUrgency,
  sortRequests,
  matchesUrgencyFilter,
  userNameOf,
} from "./requestQueue";
import { useUserProfiles } from "../../hooks/useDocsById";

const TAB_IDS = QUEUE_TABS.map((t) => t.id);
// URL parameter for each filter; the header search writes q.
const PARAM = { tab: "tab", search: "q", bloodType: "type", municipality: "muni", urgency: "urgency", selected: "request" };

/**
 * Blood Requests: KPI cards and the filterable table, grouped by workflow
 * status. Opening a row goes to the request's own page
 * (/blood-requests/:id); the filters stay in the URL, so "All blood
 * requests" on that page comes back to the same view.
 */
const ParentBloodRequestsManager = () => {
  const [params, setParams] = useSearchParams();
  const filters = {
    tab: TAB_IDS.includes(params.get(PARAM.tab)) ? params.get(PARAM.tab) : "all",
    search: params.get(PARAM.search) || "",
    bloodType: params.get(PARAM.bloodType) || "",
    municipality: params.get(PARAM.municipality) || "",
    urgency: params.get(PARAM.urgency) || "",
  };
  // Older links opened the request in a side panel (?request=<id>).
  const legacySelected = params.get(PARAM.selected);
  const location = useLocation();
  const navigate = useNavigate();

  const [requests, setRequests] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  // Live, so approvals, PRC stock notices and cancellations from the app
  // move requests between tabs and KPIs without a reload.
  useEffect(
    () =>
      onSnapshot(
        query(collection(db, "blood_requests"), orderBy("createdAt", "desc")),
        (snapshot) => {
          setRequests(snapshot.docs.map((d) => ({ id: d.id, ...d.data() })));
          setError("");
          setLoading(false);
        },
        (err) => {
          console.error("Error loading blood requests:", err);
          setError("Could not load blood requests. Check your connection and admin access.");
          setLoading(false);
        }
      ),
    []
  );

  // Requests do not store the requester's name or municipality; both come
  // from users/{uid}.
  const requesterIds = useMemo(() => requests.map((r) => r.requesterId || r.userId), [requests]);
  const profiles = useUserProfiles(requesterIds);
  const profileOf = (request) => profiles[request.requesterId || request.userId];

  const kpis = useMemo(() => requestKpis(requests), [requests]);

  // Everything except the tab, so the tab counts follow the other filters.
  const filtered = sortRequests(requests)
    .map((request) => ({
      request,
      requesterName: userNameOf(profileOf(request)),
      municipality: municipalityOf(profileOf(request)),
    }))
    .filter(
      ({ request, requesterName, municipality }) =>
        (!filters.bloodType || request.bloodType === filters.bloodType) &&
        (!filters.municipality || municipality.toLowerCase() === filters.municipality.toLowerCase()) &&
        (!filters.urgency || (showsUrgency(request) && matchesUrgencyFilter(request, filters.urgency))) &&
        matchesSearch(request, filters.search, requesterName)
    );

  const counts = { all: filtered.length };
  for (const row of filtered) {
    const tab = queueTabOf(row.request);
    counts[tab] = (counts[tab] || 0) + 1;
  }
  const rows = filters.tab === "all" ? filtered : filtered.filter((row) => queueTabOf(row.request) === filters.tab);

  const update = (changes) =>
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        for (const [key, value] of Object.entries(changes)) {
          if (value) next.set(PARAM[key], value);
          else next.delete(PARAM[key]);
        }
        return next;
      },
      { replace: true }
    );

  const onFilter = (changes) => update(changes);
  // A KPI card resets the other quick filters so its number matches the table.
  const onPick = ({ tab, urgency = "" }) => update({ tab, urgency, bloodType: "", municipality: "" });
  const open = (id) => navigate(`/blood-requests/${id}`, { state: { from: location.search } });

  if (legacySelected) return <Navigate to={`/blood-requests/${legacySelected}`} replace />;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold text-gray-900">Blood Requests</h1>
        <p className="mt-1 text-sm text-gray-600">
          Each tab is a step of the request workflow. Open a request to see its next step.
        </p>
      </div>

      <RequestKpis kpis={kpis} loading={loading} onPick={onPick} />

      <BloodRequestsPage rows={rows} counts={counts} filters={filters} onFilter={onFilter} onSelect={open} loading={loading} error={error} />

    </div>
  );
};

export default ParentBloodRequestsManager;
