import { RIDGELINE } from "./demo";
import type { PortalAccountSnapshot } from "@/lib/mgr/portal-account-view";
import type { PortalMeSnapshot } from "@/lib/mgr/portal-me-view";

const CUSTOMER = "00000000-0000-4000-8000-0000000000c1";

const SHIP_MAIN = "00000000-0000-4000-8000-0000000000s1";

const SHIP_DOCK = "00000000-0000-4000-8000-0000000000s2";

const USER = "00000000-0000-4000-8000-0000000000u1";

export const portalAccountRidgeline: PortalAccountSnapshot = {
  customer: { id: CUSTOMER, name: RIDGELINE.name },
  shipTos: [
    { id: SHIP_MAIN, label: "Main", country: "US", city: "Phoenixville", state: "PA" },
    { id: SHIP_DOCK, label: "Dock", country: "US", city: "Royersford", state: "PA" },
  ],
  membership: { userId: USER },
  deposits: [{ kegSize: "½ bbl", kegsOnDeposit: 38, depositCents: 114000 }],
};

export const portalMeRidgeline: PortalMeSnapshot = {
  email: "jordan@ridgelinetap.com",
  account: RIDGELINE.name,
};
