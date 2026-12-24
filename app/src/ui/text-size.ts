// The system's text size (Android's font size setting: the WebView multiplies every font by it, and nothing else). At normal size nothing
// is marked and nothing is loaded, so the page is exactly as designed; above it, `large-text.css` changes the layout.

/** Marks <html> with the text's scale: `data-text="large"` from 1.1, "xl" from 1.4 (Android's steps are 1.15, 1.3, 1.5, 1.8, 2). */
function mark(): void {
  const root = document.documentElement,
    scale = document.getElementById('text-probe')!.offsetHeight / 100;
  root.classList.toggle('text-tight', scale >= 1.29); // Android's 1.3 and up: the stop's header drops a word
  if (scale < 1.1) return void delete root.dataset.text;
  root.style.setProperty('--text-scale', `${scale}`);
  const first = !root.dataset.text;
  root.dataset.text = scale < 1.4 ? 'large' : 'xl';
  // The sheets were measured without these styles: lay out again once they are in. Not loaded: the next resize tries again.
  if (first)
    void import('./large-text.css').then(
      () => dispatchEvent(new Event('resize')),
      () => delete root.dataset.text,
    );
}

/** Now, and whenever the window or the text changes size (MainActivity sends `resize` for the text). */
export function watchTextSize(): void {
  mark();
  addEventListener('resize', mark, true);
}
