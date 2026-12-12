import { useEffect, useState } from 'react';

/**
 * Debounces a rapidly changing value (such as search or filter text) to avoid
 * firing an API request on every keystroke. Clears immediately when emptied.
 */
export function useDebouncedValue<T>(value: T, delayMs = 250): T {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    if (value === '' || delayMs <= 0) {
      setDebounced(value);
      return;
    }

    const timer = setTimeout(() => {
      setDebounced(value);
    }, delayMs);

    return () => {
      clearTimeout(timer);
    };
  }, [value, delayMs]);

  return debounced;
}
