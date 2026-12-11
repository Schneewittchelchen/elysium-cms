import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { RouterLink, RouterOutlet } from '@angular/router';
import { homePath, isActivePath, navHref } from '../elysium/core';
import { ElysiumPageService } from './elysium/page.service';
import { NotFoundComponent } from './pages/not-found.component';

/** Rahmen jeder Seite: Kopf mit Navigation und Sprachumschalter, Fuß. Gibt es keine Seite, steht dort die Fehlerseite. */
@Component({
  selector: 'app-root',
  imports: [RouterLink, RouterOutlet, NotFoundComponent],
  template: `
    @if (page.failure(); as status) {
      <app-not-found [status]="status" />
    } @else {
      <div class="site">
        <header class="site-header">
          <div class="container header-inner">
            <a [routerLink]="home()" class="brand">{{ site()?.name ?? 'Website' }}</a>

            <button class="menu-toggle" [attr.aria-expanded]="menuOpen()" aria-label="Menü" (click)="menuOpen.set(!menuOpen())">
              <span></span><span></span>
            </button>

            <nav class="main-nav" [class.open]="menuOpen()" aria-label="Hauptnavigation">
              @for (item of nav(); track item.id) {
                <div class="nav-item">
                  @if (item.kind === 'link') {
                    <a [attr.href]="navHref(item)" [attr.target]="item.newTab ? '_blank' : null" rel="noopener">{{ item.title }}</a>
                  } @else {
                    <a [routerLink]="item.path" [class.active]="isActivePath(item.path, page.path())">{{ item.title }}</a>
                  }
                  @if (item.children.length) {
                    <div class="subnav">
                      @for (child of item.children; track child.id) {
                        <a [routerLink]="child.path">{{ child.title }}</a>
                      }
                    </div>
                  }
                </div>
              }
            </nav>

            @if (alternates().length > 1) {
              <div class="lang-switch">
                @for (alt of alternates(); track alt.lang) {
                  <a [routerLink]="alt.path" [class.active]="alt.lang === lang()">{{ alt.lang }}</a>
                }
              </div>
            }
          </div>
        </header>

        <main>
          <router-outlet />
        </main>

        <footer class="site-footer">
          <div class="container footer-top">
            <div>
              <a [routerLink]="home()" class="footer-brand">{{ site()?.name ?? 'Website' }}</a>
              <p class="footer-note">Alle Inhalte dieser Website werden in Elysium CMS gepflegt.</p>
            </div>
            @if (nav().length) {
              <nav class="footer-nav" aria-label="Seitenübersicht">
                @for (item of nav(); track item.id) {
                  <div>
                    @if (item.kind === 'link') {
                      <a class="top" [attr.href]="navHref(item)" [attr.target]="item.newTab ? '_blank' : null" rel="noopener">{{ item.title }}</a>
                    } @else {
                      <a class="top" [routerLink]="item.path">{{ item.title }}</a>
                    }
                    @for (child of item.children; track child.id) {
                      <a class="sub" [routerLink]="child.path">{{ child.title }}</a>
                    }
                  </div>
                }
              </nav>
            }
          </div>
          <div class="container footer-bottom">
            <span>© {{ year }} {{ site()?.name }}</span>
          </div>
        </footer>
      </div>
    }
  `,
})
export class AppComponent {
  protected readonly page = inject(ElysiumPageService);
  protected readonly site = computed(() => this.page.data()?.site);
  protected readonly nav = computed(() => this.page.data()?.navigation ?? []);
  protected readonly alternates = computed(() => this.page.data()?.page.alternates ?? []);
  protected readonly lang = computed(() => this.page.data()?.page.lang);
  protected readonly home = computed(() => homePath(this.page.data()));
  protected readonly menuOpen = signal(false);
  protected readonly year = new Date().getFullYear();
  protected readonly navHref = navHref;
  protected readonly isActivePath = isActivePath;

  constructor() {
    // Nach jeder Navigation ist das Menü auf dem Handy wieder zu
    effect(() => {
      this.page.path();
      untracked(() => this.menuOpen.set(false));
    });
  }
}
