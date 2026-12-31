#!/usr/bin/env node
/**
 * Puts this checkout where templates/panels, the playground, installs the
 * package, so `pnpm dev` and `pnpm try` run it on the sources here. Part of
 * `pnpm dev:prepare`.
 */
import { linkPackage } from './try/kit.mjs'

linkPackage()
