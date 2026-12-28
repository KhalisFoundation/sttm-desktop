import React from 'react';

import { i18n } from '../../common/i18n';
import { CopyToClipboard } from '../../overlay/components/CopyToClipboard';
import getOverlayUrl from '../../overlay/utils/get-overlay-url';

// The teleprompter page's address, and the page itself as it looks now.
const TeleprompterPage = () => {
  const url = `${getOverlayUrl()}teleprompter.html`;
  return (
    <div className="teleprompter-page">
      <CopyToClipboard url={url} label="TELEPROMPTER_URL" action="copy-teleprompter-url" />
      <p className="notes">{i18n.t('SETTINGS.TELEPROMPTER_URL_MSG')}</p>
      <webview className="teleprompter-preview" src={url}></webview>
    </div>
  );
};

export default TeleprompterPage;
