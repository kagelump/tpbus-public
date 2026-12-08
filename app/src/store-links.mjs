// The app's store pages, for the app-update note (src/ota.ts storeUpdateLink). Plain JS so the browser flows read the same values.
// No country in the App Store link: Apple sends it to the person's own storefront, and on a device the system hands an apps.apple.com
// link to the App Store app. Google Play's page follows from the application id.
export const APP_STORE_URL = 'https://apps.apple.com/app/id6838646580';
export const PLAY_STORE_URL = 'https://play.google.com/store/apps/details?id=org.hinoka.tpbus';
