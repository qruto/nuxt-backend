---
title: Compliance
description: "Which laws reach an app with accounts, payments and AI, what the package does about each, and what stays with you. Not legal advice."
kind: concept
capability: tools
navigation:
  title: Overview
  icon: i-pixelarticons-university
---

An app where people sign in, pay and create things touches eight areas of law. For each one, this section says what the law asks, what the package does, and what you must decide or do yourself.

::warning
**Not legal advice.** These pages summarize primary sources as they read on the date each page gives, and link each one. Laws differ by country and change often. Confirm what applies to your app with a lawyer before you launch.
::

## Which laws reach you, and when

| Area | Reaches you when | Main sources | Page |
|---|---|---|---|
| Privacy and cookies | You have users in the EU, the UK or California, or you store anything in their browser | [GDPR](https://eur-lex.europa.eu/eli/reg/2016/679/oj), [ePrivacy Directive Art. 5(3)](https://eur-lex.europa.eu/eli/dir/2002/58/oj) | [Privacy](/docs/ship/compliance/privacy) |
| Accessibility | You sell to consumers in the EU and are not a microenterprise | [European Accessibility Act](https://eur-lex.europa.eu/eli/dir/2019/882/oj), applied since 2025-06-28 | [Accessibility](/docs/ship/compliance/accessibility) |
| AI transparency | Your app generates images, audio, video or text, or chats with people | [AI Act Art. 50](https://eur-lex.europa.eu/eli/reg/2024/1689/oj), applied since 2026-08-02 | [AI transparency](/docs/ship/compliance/ai-transparency) |
| Moderation | People upload or publish content in your app | [Digital Services Act Art. 16 to 18](https://eur-lex.europa.eu/eli/reg/2022/2065/oj), the US [TAKE IT DOWN Act](https://www.congress.gov/bill/119th-congress/senate-bill/146) | [Moderation](/docs/ship/compliance/moderation) |
| Email | You send email, above all marketing email | The mailbox providers' sender rules, [CAN-SPAM](https://www.ftc.gov/business-guidance/resources/can-spam-act-compliance-guide-business), [ePrivacy Art. 13](https://eur-lex.europa.eu/eli/dir/2002/58/oj) | [Email law](/docs/ship/compliance/email-law) |
| Subscriptions | You sell plans that renew | [Consumer Rights Directive Art. 11a](https://eur-lex.europa.eu/eli/dir/2023/2673/oj), Germany's [cancellation button](https://www.gesetze-im-internet.de/bgb/__312k.html), California's [automatic renewal law](https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=BPC&sectionNum=17602) | [Subscriptions](/docs/ship/compliance/subscriptions) |
| Security of installed apps | People install your app from a store or a download. An app used only in the browser is not covered | [Cyber Resilience Act](https://eur-lex.europa.eu/eli/reg/2024/2847/oj), reports since 2026-09-11, the rest from 2027-12-11 | [Cyber Resilience Act](/docs/ship/security/cyber-resilience) |
| Minimum age | Children could sign up | [COPPA Rule](https://www.ecfr.gov/current/title-16/chapter-I/subchapter-C/part-312), [GDPR Art. 8](https://eur-lex.europa.eu/eli/reg/2016/679/oj) | [Minimum age](/docs/build/auth/accounts/consents#what-the-law-asks-about-age) |

These laws are out of scope here:

- sector rules, such as those for health, finance and education
- the UK's children's code
- US state privacy laws other than California's
- export controls

## Who answers for what

| Who | Answers for |
|---|---|
| **You** | Your users' personal data as its controller (GDPR Art. 4(7)), the service you sell, its AI features, what people upload to it, and the email it sends |
| **Your providers** (Convex, your host, the email, monitoring and AI services, the bot check) | Handling personal data only as you tell them, under the data processing agreement you accept with each (GDPR Art. 28) |
| **Your billing provider**, as the merchant of record | Selling to your customers in its own name: checkout, payment data, tax, invoices, refunds and chargebacks. Polar's [buyer terms](https://polar.sh/legal/checkout-buyer-terms) are then the purchase contract, and it [collects VAT and sales tax](https://polar.sh/docs/merchant-of-record/introduction). |

Polar is the default. With another [billing provider](/docs/build/billing/providers), read its own terms to see what it takes on.

The package is code that runs on your accounts. It is no party to any of this. It holds no data, and its maintainers see none.

| The package | You |
|---|---|
| Lists every piece of personal data it stores, and exports or erases it on request | Write your privacy notice, choose your legal bases, accept each provider's terms |
| Keeps a dated record of each consent, with its version | Decide which consents you need and what each document says |
| Ships pages and components that are tested against WCAG | Keep your own pages accessible, and publish a statement |
| Labels generated images for people and for machines | Decide where labels show, and say when people talk to an AI |
| Takes reports about content and records each decision | Read the reports, decide them, and meet the deadlines |
| Keeps marketing email apart, with an unsubscribe in every one | Collect consent, and give your postal address |
| Records what a buyer agreed to at checkout | Write your terms, and set your refund policy |

## What it is not

- **Not a certificate.** Nothing here makes an app compliant on its own. A claim such as "meets WCAG 2.2 AA" needs an audit of your whole app.
- **Not a moderation team.** The package brings reports to your administrators. People decide them.
- **Not tax advice.** The package computes no tax.

## What this means for you

Work through these before you launch:

1. Read [Privacy](/docs/ship/compliance/privacy). Then take what each table holds from [Personal data](/docs/ship/compliance/personal-data) for your privacy notice.
2. [Set a minimum age](/docs/build/auth/accounts/consents#what-the-law-asks-about-age) that fits your users.
3. Check your own pages for [accessibility](/docs/ship/compliance/accessibility), and publish a statement.
4. If your app generates content, [label it](/docs/ship/compliance/ai-transparency).
5. If people upload or publish, [set up reports](/docs/ship/compliance/moderation).
6. Before the first marketing email, read [email law](/docs/ship/compliance/email-law).
7. Before you sell a plan that renews, read [subscription law](/docs/ship/compliance/subscriptions).
8. If people will install your app from a store, read [Cyber Resilience Act](/docs/ship/security/cyber-resilience).
9. Then go on to [Prepare for launch](/docs/ship#prepare-for-launch).
