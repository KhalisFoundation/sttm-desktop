import { version as appVersion } from '../../../../package.json';

const useStageAPI = appVersion.includes('alpha') || process.env.NODE_ENV === 'development';
const hosted = useStageAPI ? 'https://stgapi.sikhitothemax.org' : 'https://api.sikhitothemax.org';
// Development only: STTM_SYNC_API points the app at a local stand-in for the sync server
// (test/phone-mic/relay.js), so nothing in a test reaches the real one.
const local = process.env.NODE_ENV === 'development' ? process.env.STTM_SYNC_API : '';
export const API_ENDPOINT = local || hosted;

export const SOCKET_SCRIPT_SOURCE = `${API_ENDPOINT}/socket.io/socket.io.js`;

export const DESKTOP_CONFIG_API = `${API_ENDPOINT}/config/desktop`;

export const SP_API = 'https://serviceprovider.khalis.net';

export const USER_STORE_API = 'https://users.khalis.net';
