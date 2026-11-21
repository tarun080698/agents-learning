"use client";

import { useEffect, useState } from "react";

/** True at 781 px and wider (the two-column Studio), false on phones and small tablets, null until measured. */
export function useIsDesk(): boolean | null {
  const [desk, setDesk] = useState<boolean | null>(null);
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 781px)");
    const sync = () => setDesk(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);
  return desk;
}
