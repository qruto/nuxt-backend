<script setup lang="ts">
import { ref } from 'vue'

definePageMeta({ auth: true })

const { workspaces, setActive, create, invite } = useWorkspace()

const workspaceName = ref('')
const inviteEmail = ref('')
const notice = ref('')

// Each action rejects with the reason when it is refused (a taken slug, an
// address the app can't email yet): show it where the confirmations go.
async function attempt(action: () => Promise<unknown>, done: string) {
  try {
    await action()
    notice.value = done
  }
  catch (error) {
    notice.value = error instanceof Error ? error.message : String(error)
  }
}

async function addWorkspace() {
  const name = workspaceName.value.trim()
  if (!name) return
  await attempt(async () => {
    await create({ name, slug: `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${Date.now().toString(36)}` })
    workspaceName.value = ''
  }, `Workspace ${name} created.`)
}

async function sendInvite() {
  const email = inviteEmail.value.trim()
  if (!email) return
  // The invitee gets an email with an accept link; the module's built-in
  // /accept-invitation page handles the rest.
  await attempt(async () => {
    await invite({ email })
    inviteEmail.value = ''
  }, `Invitation email sent to ${email}.`)
}
</script>

<template>
  <div class="page">
    <ActivationChecklist />

    <Gate workspace>
      <!-- The content gets the active workspace; its type is optional, as other checks pass none. -->
      <template #default="{ workspace }">
        <section v-if="workspace">
          <h2>Workspace</h2>
          <div class="row">
            <select
              :value="workspace.id"
              aria-label="Active workspace"
              @change="setActive(($event.target as HTMLSelectElement).value)"
            >
              <option
                v-for="entry in workspaces"
                :key="entry.id"
                :value="entry.id"
              >
                {{ entry.name }}
              </option>
            </select>
            <form
              class="row"
              @submit.prevent="addWorkspace"
            >
              <input
                v-model="workspaceName"
                placeholder="New workspace"
                aria-label="Name of the new workspace"
              >
              <button type="submit">
                Create
              </button>
            </form>
          </div>
          <form
            class="row"
            @submit.prevent="sendInvite"
          >
            <input
              v-model="inviteEmail"
              type="email"
              placeholder="teammate@example.com"
              aria-label="Email address of the person you invite"
            >
            <button type="submit">
              Invite by email
            </button>
          </form>
        </section>
      </template>
    </Gate>

    <!--
      Every other domain is one key of defineBackend in backend/backend.ts:
      https://nuxt-backend.dev/docs/reference/configuration/project-files
    -->

    <!-- In the page before it says anything, so a screen reader speaks each notice. -->
    <p
      role="status"
      class="muted"
    >
      {{ notice }}
    </p>
  </div>
</template>
