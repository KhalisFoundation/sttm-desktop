import { version as appVersion } from '../../../../package.json';

const useStageAPI = appVersion.includes('alpha') || process.env.NODE_ENV === 'development';
export const API_ENDPOINT = useStageAPI
  ? 'https://stgapi.sikhitothemax.org'
  : 'https://api.sikhitothemax.org';

export const SOCKET_SCRIPT_SOURCE = `${API_ENDPOINT}/socket.io/socket.io.js`;

export const DESKTOP_CONFIG_API = `${API_ENDPOINT}/config/desktop`;

// PUT <this>/<id>: who uses Khalis Autopilot (addons/voice-follow/accessRequest.js)
export const AUTOPILOT_USERS_API = `${API_ENDPOINT}/autopilot-users`;

// POST: a one-file upload address for Khalis Autopilot's logs (addons/voice-follow/logUpload.js)
export const AUTOPILOT_UPLOAD_LINK_API = `${API_ENDPOINT}/autopilot/upload-link`;

export const SP_API = 'https://serviceprovider.khalis.net';

export const USER_STORE_API = 'https://users.khalis.net';
