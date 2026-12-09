import { useCallback, useState } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { WAITLIST_COUNTDOWN_TICK_MS } from '@/lib/flightSchedulePresentation';

/**
 * Current time for countdowns. Ticks while the screen is focused and the app is
 * active, and refreshes immediately when the screen regains focus or the app
 * returns to the foreground (timers do not run while iOS suspends the app).
 */
export function useCountdownClock(intervalMs: number = WAITLIST_COUNTDOWN_TICK_MS): number {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useFocusEffect(useCallback(() => {
    let timer: ReturnType<typeof setInterval> | null = null;
    const stop = () => {
      if (timer !== null) clearInterval(timer);
      timer = null;
    };
    const start = () => {
      stop();
      setNowMs(Date.now());
      timer = setInterval(() => setNowMs(Date.now()), intervalMs);
    };
    if (AppState.currentState !== 'background') start();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') start();
      else if (state === 'background') stop();
    });
    return () => {
      stop();
      subscription.remove();
    };
  }, [intervalMs]));

  return nowMs;
}
