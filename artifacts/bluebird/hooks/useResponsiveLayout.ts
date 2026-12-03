import { useMemo } from 'react';
import { useWindowDimensions, type ViewStyle } from 'react-native';
import { classifyWindow, type ResponsiveLayout } from '@/lib/responsiveLayout';

/** Live window size class; updates whenever the window is resized. */
export function useResponsiveLayout(): ResponsiveLayout & { readableColumn: ViewStyle } {
  const { width, height } = useWindowDimensions();
  return useMemo(() => {
    const layout = classifyWindow({ width, height });
    const readableColumn: ViewStyle = layout.contentMaxWidth
      ? { width: '100%', maxWidth: layout.contentMaxWidth, alignSelf: 'center' }
      : {};
    return { ...layout, readableColumn };
  }, [width, height]);
}
