// ui/platform-look: which platform's icon and colour language the app speaks. iOS (the app, and any browser on an Apple device, Macs included) gets Apple
// Maps' look: an arrow for "show where I am" and system blue for the you-are-here dot. Android and every other browser get Google
// Maps' look: the crosshair and Google blue. The root sets `data-icons` on <html> once at start (main.ts); CSS and the map read it.

export type IconStyle = 'ios' | 'material';

/** Pure: the style for a Capacitor platform ('ios' | 'android' | 'web') and, on the web, the browser's user agent. */
export function iconStyleFor(platform: string, userAgent: string): IconStyle {
  if (platform === 'ios') return 'ios';
  if (platform === 'android') return 'material';
  return /iPhone|iPad|iPod|Macintosh/.test(userAgent) ? 'ios' : 'material';
}

/** The style the page was started with (material before `data-icons` is set). */
export const iconStyle = (doc: Document = document): IconStyle => (doc.documentElement.dataset.icons === 'ios' ? 'ios' : 'material');

/** The you-are-here blue each platform's own maps use (iOS systemBlue, Google Maps' location blue). style.css `--you` matches. */
export const YOU_BLUE: Record<IconStyle, string> = { ios: '#007aff', material: '#1a73e8' };
