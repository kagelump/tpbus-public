// Names the main thread's heavy synchronous methods as work spans (measurement/work.ts), so a UI stall can say what it overlapped.
// Imported by bootstrap before anything is constructed. Each wrapper is a plain call while recording is off. Only synchronous
// methods: a span around an async one would end at its first await.
import { instrumentMethod } from '../measurement/work';
import { StaticCatalog } from '../services/static-catalog';
import { SearchController } from '../features/search/controller';
import { ScenePresenter } from '../renderer-host/scene-presenter';
import { NativeRendererClient } from '../renderers/native-renderer-client';
import { StopSheetView } from '../features/stop/view';
import { HomePanel } from '../features/home/view';
import { Router } from '../shell/router';

instrumentMethod(StaticCatalog.prototype, 'build', 'catalog_build');
instrumentMethod(SearchController.prototype, 'render', 'search_render');
instrumentMethod(ScenePresenter.prototype, 'sendTransaction', 'renderer_update');
instrumentMethod(NativeRendererClient.prototype, 'onNativeEvent', 'native_event');
instrumentMethod(StopSheetView.prototype, 'renderCards', 'stop_sheet');
instrumentMethod(HomePanel.prototype, 'paint', 'home_sheet');
instrumentMethod(Router.prototype, 'show', 'screen_change');
