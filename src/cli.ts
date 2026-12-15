#!/usr/bin/env node
import { runMain } from 'citty'
import { main, removedCommand } from './cli/main'

const removed = removedCommand(process.argv.slice(2))
if (removed) {
  console.error(`[nuxt-backend] ${removed}`)
  process.exitCode = 1
}
else {
  void runMain(main)
}
