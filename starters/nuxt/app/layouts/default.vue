<script setup lang="ts">
import { homePath, isActivePath, navHref } from '~/elysium/core';

const state = useElysiumState();
const route = useRoute();
const site = computed(() => state.value?.site);
const page = computed(() => state.value?.page);
const nav = computed(() => state.value?.navigation ?? []);
const home = computed(() => homePath(state.value));
const menuOpen = ref(false);
watch(() => route.path, () => (menuOpen.value = false));
</script>

<template>
  <div class="site">
    <header class="site-header">
      <div class="container header-inner">
        <NuxtLink :to="home" class="brand">{{ site?.name ?? 'Website' }}</NuxtLink>

        <button class="menu-toggle" :aria-expanded="menuOpen" aria-label="Menü" @click="menuOpen = !menuOpen">
          <span /><span />
        </button>

        <nav class="main-nav" :class="{ open: menuOpen }" aria-label="Hauptnavigation">
          <div v-for="item in nav" :key="item.id" class="nav-item">
            <a v-if="item.kind === 'link'" :href="navHref(item)" :target="item.newTab ? '_blank' : undefined" rel="noopener">{{ item.title }}</a>
            <NuxtLink v-else :to="item.path" :class="{ active: isActivePath(item.path, route.path) }">{{ item.title }}</NuxtLink>
            <div v-if="item.children.length" class="subnav">
              <NuxtLink v-for="child in item.children" :key="child.id" :to="child.path">{{ child.title }}</NuxtLink>
            </div>
          </div>
        </nav>

        <div v-if="(page?.alternates?.length ?? 0) > 1" class="lang-switch">
          <NuxtLink v-for="alt in page!.alternates" :key="alt.lang" :to="alt.path" :class="{ active: alt.lang === page!.lang }">
            {{ alt.lang }}
          </NuxtLink>
        </div>
      </div>
    </header>

    <main>
      <slot />
    </main>

    <footer class="site-footer">
      <div class="container footer-top">
        <div>
          <NuxtLink :to="home" class="footer-brand">{{ site?.name ?? 'Website' }}</NuxtLink>
          <p class="footer-note">Alle Inhalte dieser Website werden in Elysium CMS gepflegt.</p>
        </div>
        <nav v-if="nav.length" class="footer-nav" aria-label="Seitenübersicht">
          <div v-for="item in nav" :key="item.id">
            <a v-if="item.kind === 'link'" class="top" :href="navHref(item)" :target="item.newTab ? '_blank' : undefined" rel="noopener">{{ item.title }}</a>
            <NuxtLink v-else class="top" :to="item.path">{{ item.title }}</NuxtLink>
            <NuxtLink v-for="child in item.children" :key="child.id" class="sub" :to="child.path">{{ child.title }}</NuxtLink>
          </div>
        </nav>
      </div>
      <div class="container footer-bottom">
        <span>© {{ new Date().getFullYear() }} {{ site?.name }}</span>
      </div>
    </footer>
  </div>
</template>
