import { Capacitor, registerPlugin } from '@capacitor/core';
import { createInstallationIdentity } from '../core/installation-identity';

interface InstallationIdentityBridge {
  loadOrCreate(): Promise<{ id: string }>;
  rotate(): Promise<{ id: string }>;
}

const plugin = registerPlugin<InstallationIdentityBridge>('InstallationIdentity');
const available = () => Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('InstallationIdentity');

// A legacy native shell or browser has no durable installation identity. There is no web storage fallback.
export const installationIdentity = createInstallationIdentity({
  loadOrCreate: async () => (available() ? (await plugin.loadOrCreate()).id : undefined),
  rotate: async () => (available() ? (await plugin.rotate()).id : undefined),
});
