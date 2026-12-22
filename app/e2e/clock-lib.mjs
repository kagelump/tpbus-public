// The app's clock in a browser flow, for a flow whose screens depend on the hour (at night the planner has other options).

/** Moves `Date` by `ms`, and the stamps of location fixes with it; it keeps running. Self-contained: it runs in the page and in the worker, from its source. */
function shiftClock(ms) {
  const RealDate = Date;
  globalThis.Date = class extends RealDate {
    constructor(...args) {
      if (args.length) super(...args);
      else super(RealDate.now() + ms);
    }
    static now() {
      return RealDate.now() + ms;
    }
  };
  const geo = globalThis.Geolocation?.prototype;
  for (const name of geo ? ['getCurrentPosition', 'watchPosition'] : []) {
    const real = geo[name];
    geo[name] = function (ok, ...rest) {
      return real.call(this, p => ok({ coords: p.coords, timestamp: p.timestamp + ms }), ...rest);
    };
  }
}

/**
 * Starts the app's clock at a time of a weekday (Wednesday 2026-12-02 in Taipei), in the page and in the data worker, whatever the time
 * is. Call it before the page loads.
 * @param {string} time "10:30"
 */
export async function startClockAt(page, time) {
  const ms = Date.parse(`2026-12-02T${time}:00+08:00`) - Date.now();
  await page.addInitScript(shiftClock, ms);
  await page.route(/\/src\/data\/worker\.ts/, async route => {
    const res = await route.fetch();
    await route.fulfill({ response: res, body: `(${shiftClock})(${ms});\n${await res.text()}` });
  });
}
