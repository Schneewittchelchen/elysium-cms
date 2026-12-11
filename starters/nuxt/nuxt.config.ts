// https://nuxt.com/docs/api/configuration/nuxt-config
export default defineNuxtConfig({
  compatibilityDate: '2025-07-15',
  devtools: { enabled: true },
  css: ['~/assets/main.css'],
  runtimeConfig: {
    public: {
      /** Adresse des CMS – per NUXT_PUBLIC_ELYSIUM_URL überschreibbar */
      elysiumUrl: 'http://localhost:4000',
      /** Umgebung dieses Frontends wie im CMS unter Einstellungen → Frontends (für Elemente, die nur dort erscheinen) */
      elysiumEnv: '',
    },
  },
});
