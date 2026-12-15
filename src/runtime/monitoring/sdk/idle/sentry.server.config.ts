// The SDK's config directory when the browser starts the SDK at idle
// (../idle.client.ts): the server's config alone, so the SDK's module adds
// none of its client plugins, and nothing imports the SDK up front.
import { startServerSdk } from '../start-server'

startServerSdk()
