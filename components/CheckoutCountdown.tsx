'use client';

import { useEffect, useState } from 'react';

/** Compute from an absolute deadline so background tabs catch up on return. */
export function useCheckoutCountdown(deadline: number | null) {
  const [clock, setClock] = useState<{ deadline: number; seconds: number }>();
  useEffect(() => {
    if (deadline === null) return;
    let timer: number | undefined;
    function tick() {
      const seconds = Math.max(0, Math.ceil((deadline! - Date.now()) / 1000));
      setClock({ deadline: deadline!, seconds });
      if (seconds) timer = window.setTimeout(tick, 1000);
    }
    timer = window.setTimeout(tick, 0);
    return () => window.clearTimeout(timer);
  }, [deadline]);
  return deadline !== null && clock?.deadline === deadline ? clock.seconds : null;
}

export function checkoutCountdown(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
