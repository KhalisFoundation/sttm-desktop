import React, { useEffect, useState } from 'react';

import { i18n } from '../../common/i18n';
import { CopyToClipboard } from '../../overlay/components/CopyToClipboard';
import getOverlayUrl from '../../overlay/utils/get-overlay-url';
import { filterRequiredVerseItems } from '../../navigator/shabad/utils';

const { teleprompterLines } = require('../../navigator/shabad/utils/teleprompter-lines');
const { loadShabad } = require('../../banidb');

// The example in the preview while no Shabad is open (Ang 589), read from the database.
const EXAMPLE = { shabadId: 2228, verseId: 25700 };

// The teleprompter page's address, and a small preview of the page as it looks now.
const TeleprompterPage = () => {
  const url = `${getOverlayUrl()}teleprompter.html`;
  const [example, setExample] = useState('');

  useEffect(() => {
    let open = true;
    loadShabad(EXAMPLE.shabadId)
      .then((rows) => {
        if (!open) return;
        const verses = filterRequiredVerseItems([...rows]);
        const current = verses.findIndex(({ verseId }) => verseId === EXAMPLE.verseId);
        const data = JSON.stringify({ lines: teleprompterLines(verses), current });
        setExample(`#${encodeURIComponent(data)}`);
      })
      .catch(() => {}); // no database yet: the preview is empty until a Shabad is open
    return () => {
      open = false;
    };
  }, []);

  return (
    <div className="teleprompter-page">
      <CopyToClipboard url={url} label="TELEPROMPTER_URL" action="copy-teleprompter-url" />
      <p className="notes">{i18n.t('SETTINGS.TELEPROMPTER_URL_MSG')}</p>
      <webview key={example} className="teleprompter-preview" src={`${url}${example}`}></webview>
    </div>
  );
};

export default TeleprompterPage;
