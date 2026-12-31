<script setup lang="ts">
/**
 * One packaged legal page's body: the privacy policy, the terms of
 * service, the subprocessor list or the accessibility statement, filled
 * from `appConfig.backend.legal`, the brand and the capabilities the app
 * uses, under the "not legal advice" note (the `legal.disclaimer` label,
 * which an empty string removes), with links to the other legal pages. In
 * development, a note names the `appConfig.backend.legal` keys still unset.
 *
 * Internal: the body of the `privacy`, `terms`, `subprocessors` and
 * `accessibility` pages, built on `useLegalDocument`. It renders the
 * public parts by name (`<LegalProcessors>`, `<LegalStorage>`,
 * `<LegalModeration>`, `<LegalContactPoints>`), so a
 * component of the app's under either name replaces it here too. Replace
 * a page with your own at its path to write it yourself.
 *
 * @internal
 */
import type { LegalPageKey } from '../../../convex/auth/account/legal'
import LegalCompany from './LegalCompany.vue'
import LegalDataMap from './LegalDataMap.vue'
import { useLegalDocument, useLegalHealth } from './legal'

const props = defineProps<{
  /** Which legal page this is. */
  page: LegalPageKey
}>()

const { data: health } = await useLegalHealth()
const legal = useLegalDocument(props.page, health)
const { t, details, app, paths } = legal
</script>

<template>
  <article
    data-legal="document"
    :data-legal-page="page"
  >
    <p
      v-if="t('disclaimer')"
      data-legal="disclaimer"
      role="note"
    >
      {{ t('disclaimer') }}
    </p>
    <p
      v-if="legal.showMissing.value"
      data-legal="unset"
      role="note"
    >
      {{ t('unset', { fields: legal.missing.value.join(', ') }) }}
    </p>

    <p
      v-if="legal.version.value"
      data-legal="version-line"
    >
      {{ t('version', { version: legal.version.value }) }}
    </p>

    <template v-if="page === 'privacy'">
      <p data-legal="intro">
        {{ t('privacy.intro', { app }) }}
      </p>
      <section data-legal="section">
        <h2 data-legal="title">
          {{ t('controller.title') }}
        </h2>
        <p v-if="details.company">
          {{ t('controller.company', { app, company: details.company }) }}
          {{ t('privacy.controller') }}
        </p>
        <p v-else>
          {{ t('privacy.controller') }}
        </p>
        <LegalCompany
          :legal="legal"
          :fields="['address', 'phone', 'registration', 'vat', 'contact', 'dpo']"
        />
      </section>
      <section data-legal="section">
        <h2 data-legal="title">
          {{ t('privacy.dataTitle') }}
        </h2>
        <p>{{ t('privacy.dataIntro') }}</p>
        <LegalDataMap :legal="legal" />
      </section>
      <section data-legal="section">
        <h2 data-legal="title">
          {{ t('privacy.purposesTitle') }}
        </h2>
        <table data-legal="purposes">
          <thead>
            <tr>
              <th scope="col">
                {{ t('privacy.purpose') }}
              </th>
              <th scope="col">
                {{ t('privacy.basis') }}
              </th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="row in legal.purposes.value"
              :key="row.key"
              :data-purpose="row.key"
            >
              <td>{{ t(`purposes.${row.key}.purpose`) }}</td>
              <td>{{ t(`bases.${row.basis}`) }}</td>
            </tr>
          </tbody>
        </table>
        <p>{{ t('privacy.required') }}</p>
      </section>
      <section data-legal="section">
        <h2 data-legal="title">
          {{ t('privacy.processorsTitle') }}
        </h2>
        <p>{{ t('privacy.processorsIntro') }}</p>
        <LegalProcessors />
        <p>{{ details.contact ? t('privacy.transfers', { contact: details.contact }) : t('privacy.transfersNoContact') }}</p>
        <p v-if="paths.subprocessors.value">
          <NuxtLink :to="paths.subprocessors.value">
            {{ t('privacy.processorsLink') }}
          </NuxtLink>
        </p>
      </section>
      <section data-legal="section">
        <h2 data-legal="title">
          {{ t('privacy.storageTitle') }}
        </h2>
        <p>{{ t('privacy.storageIntro') }}</p>
        <LegalStorage />
      </section>
      <section data-legal="section">
        <h2 data-legal="title">
          {{ t('privacy.rightsTitle') }}
        </h2>
        <ul data-legal="rights">
          <li>
            {{ t('privacy.rightsAccess') }}
            <NuxtLink
              v-if="paths.security.value"
              :to="paths.security.value"
            >
              {{ t('privacy.rightsAccessLink') }}
            </NuxtLink>
          </li>
          <li>
            {{ t('privacy.rightsCorrect') }}
            <NuxtLink
              v-if="paths.profile.value"
              :to="paths.profile.value"
            >
              {{ t('privacy.rightsCorrectLink') }}
            </NuxtLink>
          </li>
          <li>{{ t('privacy.rightsPortable') }}</li>
          <li>{{ t('privacy.rightsObject') }}</li>
          <li>{{ t('privacy.rightsWithdraw') }}</li>
          <li>{{ details.contact ? t('privacy.rightsOther', { contact: details.contact }) : t('privacy.rightsOtherNoContact') }}</li>
          <li>{{ t('privacy.rightsComplain') }}</li>
        </ul>
      </section>
      <section data-legal="section">
        <h2 data-legal="title">
          {{ t('privacy.changesTitle') }}
        </h2>
        <p>{{ t('privacy.changes') }}</p>
      </section>
    </template>

    <template v-else-if="page === 'terms'">
      <p data-legal="intro">
        {{ t('terms.intro', { app }) }}
        <template v-if="details.company">
          {{ t('controller.company', { app, company: details.company }) }}
        </template>
      </p>
      <section data-legal="section">
        <h2 data-legal="title">
          {{ t('terms.accountTitle') }}
        </h2>
        <p>{{ t('terms.account') }}</p>
      </section>
      <section
        v-if="legal.merchant.value"
        data-legal="section"
      >
        <h2 data-legal="title">
          {{ t('terms.plansTitle') }}
        </h2>
        <p>{{ t('terms.plans') }}</p>
        <p>
          {{ t('terms.merchant', { merchant: legal.merchant.value.name }) }}
          <a
            v-if="legal.merchant.value.terms"
            :href="legal.merchant.value.terms"
            rel="noopener"
            target="_blank"
          >{{ t('terms.merchantLink') }}</a>
        </p>
        <p
          v-if="paths.cancel.value"
          data-legal="cancel"
        >
          {{ t('terms.cancel') }}
          <NuxtLink :to="paths.cancel.value">
            {{ t('terms.cancelLink') }}
          </NuxtLink>
        </p>
        <p
          v-if="legal.withdrawal.value"
          data-legal="withdrawal"
        >
          {{ t('terms.withdrawal') }}
        </p>
      </section>
      <section data-legal="section">
        <h2 data-legal="title">
          {{ t('terms.contentTitle') }}
        </h2>
        <p>{{ t('terms.content') }}</p>
        <p v-if="paths.report.value">
          {{ t('terms.report') }}
          <NuxtLink :to="paths.report.value">
            {{ t('terms.reportLink') }}
          </NuxtLink>
        </p>
      </section>
      <section
        v-if="paths.report.value"
        data-legal="section"
      >
        <h2 data-legal="title">
          {{ t('moderation.title') }}
        </h2>
        <LegalModeration />
      </section>
      <section
        v-if="legal.ai.value"
        data-legal="section"
      >
        <h2 data-legal="title">
          {{ t('terms.aiTitle') }}
        </h2>
        <p>{{ t('terms.ai') }}</p>
      </section>
      <section data-legal="section">
        <h2 data-legal="title">
          {{ t('terms.endTitle') }}
        </h2>
        <p>{{ t('terms.end') }}</p>
        <p v-if="paths.privacy.value">
          <NuxtLink :to="paths.privacy.value">
            {{ t('terms.privacy') }}
          </NuxtLink>
        </p>
      </section>
      <section data-legal="section">
        <h2 data-legal="title">
          {{ t('terms.contactTitle') }}
        </h2>
        <p v-if="details.contact">
          {{ t('terms.contact', { contact: details.contact }) }}
        </p>
        <LegalContactPoints :except="legal.usersIsContact.value ? ['users'] : []" />
        <LegalCompany
          :legal="legal"
          :fields="['address', 'phone', 'registration', 'capital', 'vat', 'director', 'host']"
        />
        <p>{{ t('terms.changes') }}</p>
      </section>
      <section
        v-if="legal.mediator.value"
        data-legal="section"
      >
        <h2 data-legal="title">
          {{ t('terms.disputesTitle') }}
        </h2>
        <p data-legal="mediator">
          {{ t('terms.disputes') }}
          <a
            v-if="legal.mediator.value.url"
            :href="legal.mediator.value.url"
            rel="noopener"
            target="_blank"
          >{{ legal.mediator.value.name }}</a>
          <template v-else>
            {{ legal.mediator.value.name }}
          </template>
        </p>
      </section>
    </template>

    <template v-else-if="page === 'subprocessors'">
      <p data-legal="intro">
        {{ t('subprocessors.intro', { app }) }}
      </p>
      <LegalProcessors />
    </template>

    <template v-else>
      <p data-legal="intro">
        {{ t('accessibility.intro', { app }) }}
      </p>
      <section data-legal="section">
        <h2 data-legal="title">
          {{ t('accessibility.standardTitle') }}
        </h2>
        <p>{{ t('accessibility.standard') }}</p>
      </section>
      <section data-legal="section">
        <h2 data-legal="title">
          {{ t('accessibility.checkTitle') }}
        </h2>
        <p>{{ t('accessibility.check') }}</p>
      </section>
      <section data-legal="section">
        <h2 data-legal="title">
          {{ t('accessibility.gapsTitle') }}
        </h2>
        <p>{{ t('accessibility.gaps') }}</p>
      </section>
      <section data-legal="section">
        <h2 data-legal="title">
          {{ t('accessibility.reportTitle') }}
        </h2>
        <p>{{ details.contact ? t('accessibility.report', { contact: details.contact }) : t('accessibility.reportNoContact') }}</p>
        <p>{{ t('accessibility.authority') }}</p>
      </section>
    </template>

    <nav
      v-if="legal.links.value.length > 0"
      data-legal="links"
      :aria-label="t('nav')"
    >
      <ul>
        <li
          v-for="link in legal.links.value"
          :key="link.key"
        >
          <NuxtLink :to="link.to">
            {{ t(`pages.${link.key}`) }}
          </NuxtLink>
        </li>
      </ul>
    </nav>
  </article>
</template>

<style src="./LegalDocument.css"></style>
