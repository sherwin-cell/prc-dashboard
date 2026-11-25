import { useEffect, useState } from "react";
import { collection, onSnapshot, query, where } from "firebase/firestore";

import { db } from "../firebase/config";
import { pendingCancellationOf } from "../constants/statuses";

/** Live number of cancellation requests waiting for PRC (X2); null while loading. */
export function usePendingCancellationCount() {
  const [count, setCount] = useState(null);

  useEffect(
    () =>
      onSnapshot(
        query(collection(db, "blood_requests"), where("cancellationRequest.status", "==", "pending")),
        (snapshot) =>
          setCount(
            snapshot.docs.filter((d) => d.data().archived !== true && pendingCancellationOf(d.data())).length
          ),
        (error) => console.error("Could not count cancellation requests:", error)
      ),
    []
  );

  return count;
}
