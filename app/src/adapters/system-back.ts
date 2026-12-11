import { Capacitor, registerPlugin } from '@capacitor/core';

interface SystemBackBridge {
  setHandlesBack(options: { enabled: boolean }): Promise<void>;
}

const plugin = registerPlugin<SystemBackBridge>('SystemBack');

/**
 * Tells Android's shell whether the page has something for Back to close (shell/back-chain's `peek('system')`), so MainActivity's Back
 * callback is enabled only then and Android's predictive Back previews going home otherwise. Undefined where there is no such shell (the
 * web, iOS, or an older Android binary, which keeps its callback always enabled and asks the page on every Back).
 */
export function nativeOwnsBack(available = () => Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('SystemBack')) {
  if (!available()) return undefined;
  // A rejection reaches shell/back-chain, which asks again at its next check; until then the callback stays as it was.
  return (owns: boolean) => plugin.setHandlesBack({ enabled: owns });
}
