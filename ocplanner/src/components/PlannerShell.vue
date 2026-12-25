<template>
  <div class="planner-shell">
    <aside class="planner-sidebar" :aria-label="$gettext('Planner navigation')">
      <div class="planner-brand">
        <strong>Planner</strong>
        <span>{{ $gettext('Calendar, contacts and tasks') }}</span>
      </div>

      <nav class="planner-nav">
        <router-link
          v-for="item in appItems"
          :key="item.name"
          :to="item.route.path"
          class="planner-nav-link"
          :class="{ active: isActive(item.route.path) }"
          :title="item.name"
        >
          <oc-icon :name="item.icon" size="small" />
          <span>{{ item.name }}</span>
        </router-link>

        <router-link
          :to="SETTINGS_TARGET"
          class="planner-nav-link"
          :class="{ active: isSettings }"
          :title="$gettext('Settings')"
          @click="openSettings"
        >
          <oc-icon name="settings-3" size="small" />
          <span>{{ $gettext('Settings') }}</span>
        </router-link>
      </nav>

      <div class="planner-sidebar-footer">
        <router-link
          :to="OPENCLOUD_HOME_ROUTE"
          class="planner-nav-link planner-nav-link--back"
          :title="$gettext('Back to OpenCloud')"
        >
          <oc-icon name="arrow-left-s" size="small" />
          <span>{{ $gettext('Back to OpenCloud') }}</span>
        </router-link>
      </div>
    </aside>

    <div class="planner-content">
      <router-view />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useGettext } from 'vue3-gettext'
import { useRoute } from '@opencloud-eu/web-pkg'
import { getAdminConfig } from '../config/appConfig'
import { useSettings } from '../settings/settingsStore'
import {
  OPENCLOUD_HOME_ROUTE,
  SETTINGS_TARGET,
  buildInAppNavItems,
  effectiveEnabledApps,
  settingsSectionForPath
} from '../navigation'
import { requestSettingsTab } from '../settings/pendingTab'

defineOptions({ name: 'PlannerShell' })

const { $gettext } = useGettext()
const { settings } = useSettings()
const route = useRoute()

const enabledApps = computed(() => effectiveEnabledApps(getAdminConfig(), settings.value))
const appItems = computed(() =>
  buildInAppNavItems(enabledApps.value, $gettext).filter(
    (item) => item.route.path !== OPENCLOUD_HOME_ROUTE
  )
)

const currentPath = computed(() =>
  typeof route.value?.path === 'string' ? route.value.path : ''
)

function isActive(path: string): boolean {
  return currentPath.value === path || currentPath.value.startsWith(`${path}/`)
}

const isSettings = computed(() =>
  currentPath.value === SETTINGS_TARGET.path || currentPath.value.startsWith(`${SETTINGS_TARGET.path}/`)
)

function openSettings(): void {
  requestSettingsTab(settingsSectionForPath(currentPath.value))
}
</script>
