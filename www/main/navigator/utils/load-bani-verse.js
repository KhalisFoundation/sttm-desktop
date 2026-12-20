import Noty from 'noty';
import banidb from '../../banidb';
import { i18n } from '../../common/i18n';

export const loadBaniVerse = (baniId, verseId, baniLength, nextLine = false) =>
  // mangalPosition was removed from arguments and filter
  // mangalPosition = 'current',
  // .filter(result => result.MangalPosition !== mangalPosition)
  banidb
    .loadBani(baniId, baniLength)
    .then((allVerses) => {
      const verses = allVerses
        .filter((rowDb) => rowDb.MangalPosition !== 'above')
        .map((rowDb) => {
          let row = rowDb;
          if (rowDb.Verse) {
            row = rowDb.Verse;
          }
          if (rowDb.Custom) {
            row = rowDb.Custom;
            row.shabadID = rowDb.Bani.Token;
          }
          row.crossPlatformID = rowDb.ID;
          return row;
        })
        .filter((verse) => verse !== null);
      if (nextLine) {
        // Verse IDs don't follow the order of a bani (Asa di Vaar mixes lines from
        // different parts of Gurbani, and custom lines have IDs of their own), so
        // the next line is the row after the current one, not the one with ID + 1.
        const index = verses.findIndex((verse) => verse.ID === verseId);
        return index === -1 || index + 1 >= verses.length ? [] : [verses[index + 1]];
      }
      return verses.filter((verse) => verse.ID === verseId);
    })
    .catch((err) => {
      new Noty({
        type: 'error',
        text: `${i18n.t('BANI.LOAD_ERROR', { erroneousOperation: 'Bani verse' })} : ${err}`,
        timeout: 5000,
        modal: true,
      }).show();
    });
