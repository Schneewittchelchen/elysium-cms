import { inject, provideAppInitializer, provideBrowserGlobalErrorListeners, type ApplicationConfig } from '@angular/core';
import { provideRouter, withInMemoryScrolling } from '@angular/router';
import { routes } from './app.routes';
import { ElysiumPageService } from './elysium/page.service';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    // Wie in den anderen Vorlagen: neue Seite oben beginnen, „Zurück“ springt an die alte Stelle, #anker scrollen
    provideRouter(routes, withInMemoryScrolling({ scrollPositionRestoration: 'enabled', anchorScrolling: 'enabled' })),
    // Besucherstatistik und Live-Updates – einmal beim Start
    provideAppInitializer(() => inject(ElysiumPageService).connect()),
  ],
};
