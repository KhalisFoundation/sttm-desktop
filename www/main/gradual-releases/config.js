import { DESKTOP_CONFIG_API } from '../common/constants/api-urls';

const REQUEST_TIMEOUT = 10000;

// In development, STTM_TEST_COUNTRY=IN npm start makes the API answer as if the
// request came from that country (a local API can't locate localhost).
export const testCountryHeaders = () =>
  process.env.NODE_ENV === 'development' && process.env.STTM_TEST_COUNTRY
    ? { 'x-country-code': process.env.STTM_TEST_COUNTRY }
    : {};

const request = async () => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT);
  try {
    const response = await fetch(DESKTOP_CONFIG_API, {
      signal: controller.signal,
      cache: 'no-store',
      headers: testCountryHeaders(),
    });
    return response.ok ? await response.json() : null;
  } finally {
    clearTimeout(timer);
  }
};

let answer;
// The server's answer: asked once per launch and shared by everything that needs it. `fresh` asks again
// (an app left open for days must still hear that something was switched off).
export const fetchConfig = ({ fresh = false } = {}) => {
  if (fresh || !answer) answer = request();
  return answer;
};
