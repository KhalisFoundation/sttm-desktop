// "Autopilot guide · WhatsApp group · Slack": one quiet line under "Check this computer" in the Voice Autopilot
// panel (shown only while Voice Autopilot is not listening).
import React from 'react';
import { i18n } from '../../../common/i18n';

const { shell } = require('electron');
const { WHATSAPP_URL, SLACK_URL, guidePath } = require('./guideLinks');

const HelpLinks = () => {
  if (!shell) return null;
  return (
    <div className="vf-hw vf-help">
      <button
        type="button"
        className="vf-hw-link vf-help-guide"
        title={i18n.t('VOICE_FOLLOW.HELP_GUIDE_TIP')}
        onClick={() => shell.openPath(guidePath(__dirname))}
      >
        <i className="fa fa-book" aria-hidden="true" /> {i18n.t('VOICE_FOLLOW.HELP_GUIDE')}
      </button>
      {' · '}
      <button
        type="button"
        className="vf-hw-link vf-help-wa"
        title={i18n.t('VOICE_FOLLOW.HELP_WHATSAPP_TIP')}
        onClick={() => shell.openExternal(WHATSAPP_URL)}
      >
        <i className="fa fa-whatsapp" aria-hidden="true" /> {i18n.t('VOICE_FOLLOW.HELP_WHATSAPP')}
      </button>
      {' · '}
      <button
        type="button"
        className="vf-hw-link vf-help-slack"
        title={i18n.t('VOICE_FOLLOW.HELP_SLACK_TIP')}
        onClick={() => shell.openExternal(SLACK_URL)}
      >
        <i className="fa fa-slack" aria-hidden="true" /> {i18n.t('VOICE_FOLLOW.HELP_SLACK')}
      </button>
    </div>
  );
};

export default HelpLinks;
