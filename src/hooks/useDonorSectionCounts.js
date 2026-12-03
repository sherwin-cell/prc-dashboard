import { useEffect, useState } from "react";
import { collection, onSnapshot, query, where } from "firebase/firestore";

import { db } from "../firebase/config";
import { donorSectionCounts } from "../features/donors/donorJourney";
import { phToday } from "../services/firestore/appointmentSlots";

/** Live counts of donor work waiting for PRC, per sidebar page; null while loading. */
export function useDonorSectionCounts() {
  const [counts, setCounts] = useState(null);
  // Donations waiting for the lab result (Donations page).
  const [waitingForLab, setWaitingForLab] = useState(0);

  useEffect(() => {
    const stopDonors = onSnapshot(
      collection(db, "donors"),
      (snapshot) => setCounts(donorSectionCounts(snapshot.docs.map((d) => ({ id: d.id, ...d.data() })), phToday())),
      (error) => console.error("Could not count donor work:", error)
    );
    const stopDonations = onSnapshot(
      query(collection(db, "donations"), where("availabilityStatus", "==", "pending_lab")),
      (snapshot) => setWaitingForLab(snapshot.size),
      () => setWaitingForLab(0)
    );
    return () => {
      stopDonors();
      stopDonations();
    };
  }, []);

  return counts && { ...counts, donations: waitingForLab, total: counts.total + waitingForLab };
}
