import { useEffect, useState } from "react";

import { subscribeToDonationSettings } from "../services/firestore/donationIntervalService";

/**
 * Live settings/donation: { settings, loading, error }. `settings` is null
 * until PRC saves one; callers then show the unconfirmed 3-month fallback.
 */
export function useDonationSettings() {
  const [state, setState] = useState({ settings: null, loading: true, error: "" });

  useEffect(
    () =>
      subscribeToDonationSettings(
        (settings) => setState({ settings, loading: false, error: "" }),
        () => setState({ settings: null, loading: false, error: "Could not load the donation interval setting." })
      ),
    []
  );

  return state;
}
