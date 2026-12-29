import sanitizeHtml from 'sanitize-html';
import { allowedAnnouncementTags } from '../constants/slidedb';

// Announcement text comes from the Announcement box, a Bani Controller and the local controller
// endpoint, and is shown as HTML in windows that run with Node.js. Only plain formatting gets
// through. h1 and the hidden span are what the app's own sync code slide uses
// (TOOLBAR.SYNC_CONTROLLER.SYNC_STRING).
const options = {
  allowedTags: [...allowedAnnouncementTags, 'h1', 'span'],
  allowedAttributes: { span: ['class'] },
  allowedClasses: { span: ['d-none'] },
};

const cleanAnnouncement = (text) => sanitizeHtml(typeof text === 'string' ? text : '', options);

export default cleanAnnouncement;
