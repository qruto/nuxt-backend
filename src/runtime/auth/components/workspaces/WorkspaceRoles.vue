<script setup lang="ts">
import { computed, nextTick, reactive, ref } from 'vue'
import { busyAttributes } from '../../../core/a11y'
import type { WorkspaceRolesProps } from '../../../parts'
import type { WorkspaceRole } from '../../composables/use-workspace-roles'
import { injectWorkspaceSettingsContext } from './workspace-settings'

/** `<WorkspaceSettings>`'s roles, for whoever manages them: the ones the workspace made, what each lets its holder do and how many people have it, and a form that makes or changes one. A role nobody has can be deleted. */
defineOptions({ name: 'WorkspaceRoles' })
const props = defineProps<WorkspaceRolesProps>()
const view = injectWorkspaceSettingsContext('WorkspaceRoles')
const { t } = view.labels

const context = computed(() => view.context.value)
const pending = (key: string) => context.value.pending === key
const made = computed(() => props.roles.roles.value)
const listed = computed(() => props.roles.permissions.value)
const held = (name: string) => props.permissions.can(name)
/** What a role lets its holder do, in words. */
const abilities = ({ permissions }: WorkspaceRole) => listed.value.filter(({ name }) => permissions.includes(name)).map(({ label }) => label).join(' · ') || t('roles.nothing')
/** How many people have the role, those invited with it included. */
const holders = ({ members, invitations }: WorkspaceRole) => members + invitations

// One form, for a new role or for the one being changed. Closing it hands the focus back to the button that opened it; where that button is gone, and once a role is, to the heading.
const open = ref(false)
const draft = reactive<{ id?: string, name: string, permissions: string[] }>({ id: undefined, name: '', permissions: [] })
const nameInput = ref<HTMLInputElement | null>(null)
const section = ref<HTMLElement | null>(null)
async function focusOn(button?: string) {
  await nextTick()
  const target = button && section.value?.querySelector<HTMLElement>(button)
  ;(target || section.value?.querySelector<HTMLElement>('[data-settings="section-title"]'))?.focus()
}
async function edit(role?: WorkspaceRole) {
  // A new role starts with what a plain member may do, so nobody who gets it loses that by an oversight.
  Object.assign(draft, role
    ? { id: role.id, name: role.name, permissions: [...role.permissions] }
    : { id: undefined, name: '', permissions: listed.value.filter(entry => entry.role === 'member').map(({ name }) => name) })
  open.value = true
  await nextTick()
  nameInput.value?.focus()
}
async function close() {
  open.value = false
  await focusOn(draft.id === undefined ? '[data-settings="add-role"]' : `[data-role-id="${draft.id}"] [data-settings="edit-role"]`)
}
async function save() {
  if (await context.value.saveRole({ ...draft })) await close()
}
async function remove(role: WorkspaceRole) {
  if (!await context.value.deleteRole(role)) return
  if (draft.id === role.id) open.value = false
  await focusOn()
}
</script>

<template>
  <section
    ref="section"
    data-settings="section-roles"
    :aria-busy="roles.isLoading.value ? 'true' : undefined"
  >
    <h3
      data-settings="section-title"
      tabindex="-1"
    >
      {{ t('roles.title') }}
    </h3>
    <p data-settings="roles-intro">
      {{ t('roles.intro') }}
    </p>
    <ul
      v-if="made.length"
      data-settings="role-list"
    >
      <li
        v-for="role in made"
        :key="role.id"
        data-settings="role"
        :data-role-id="role.id"
      >
        <span data-settings="role-name">{{ role.name }}</span>
        <span data-settings="role-holders">{{ holders(role) ? t('roles.holders', { count: holders(role) }) : t('roles.unused') }}</span>
        <span data-settings="role-actions">
          <button
            data-settings="edit-role"
            type="button"
            :aria-label="t('roles.editNamed', { name: role.name })"
            @click="edit(role)"
          >
            {{ t('roles.edit') }}
          </button>
          <button
            v-if="!holders(role)"
            data-settings="delete-role"
            type="button"
            v-bind="busyAttributes(pending(`role-delete:${role.id}`))"
            :aria-label="pending(`role-delete:${role.id}`) ? undefined : t('roles.deleteNamed', { name: role.name })"
            @click="remove(role)"
          >
            {{ pending(`role-delete:${role.id}`) ? t('roles.deleting') : t('roles.delete') }}
          </button>
        </span>
        <span data-settings="role-abilities">{{ abilities(role) }}</span>
      </li>
    </ul>
    <form
      v-if="open"
      data-settings="role-form"
      :aria-labelledby="view.partId('role-form', 'title')"
      @submit.prevent="save"
    >
      <h4
        :id="view.partId('role-form', 'title')"
        data-settings="role-form-title"
      >
        {{ draft.id === undefined ? t('roles.adding') : t('roles.editing') }}
      </h4>
      <label data-settings="label-role-name">
        {{ t('roles.name') }}
        <input
          ref="nameInput"
          v-model="draft.name"
          data-settings="input-role-name"
          type="text"
          maxlength="40"
          autocomplete="off"
          required
        >
      </label>
      <fieldset data-settings="role-permissions">
        <legend data-settings="role-permissions-title">
          {{ t('roles.can.title') }}
        </legend>
        <label
          v-for="permission in listed"
          :key="permission.name"
          data-settings="role-permission"
          :data-beyond="held(permission.name) ? undefined : ''"
        >
          <input
            v-model="draft.permissions"
            data-settings="input-role-permission"
            type="checkbox"
            :value="permission.name"
            :disabled="!held(permission.name)"
          >
          <span data-settings="role-permission-label">{{ permission.label }}</span>
          <span
            v-if="!held(permission.name)"
            data-settings="role-permission-hint"
          >{{ t('roles.beyond') }}</span>
        </label>
      </fieldset>
      <span data-settings="role-form-actions">
        <button
          data-settings="save-role"
          type="submit"
          v-bind="busyAttributes(pending(`role-save:${draft.id ?? 'new'}`))"
        >
          {{ pending(`role-save:${draft.id ?? 'new'}`) ? t('roles.saving') : t('roles.save') }}
        </button>
        <button
          data-settings="close-role"
          type="button"
          @click="close"
        >
          {{ t('roles.back') }}
        </button>
      </span>
    </form>
    <div
      v-else-if="made.length < roles.max.value"
      data-settings="role-form-actions"
    >
      <button
        data-settings="add-role"
        type="button"
        @click="edit()"
      >
        {{ t('roles.add') }}
      </button>
    </div>
  </section>
</template>

<style src="./WorkspaceRoles.css"></style>
