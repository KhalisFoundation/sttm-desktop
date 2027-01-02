import { useStoreActions, useStoreState } from 'easy-peasy';
import insertSlide from '../constants/slidedb';
import { i18n } from '../i18n';

const remote = require('@electron/remote');

const analytics = remote.getGlobal('analytics');

export const useSlides = () => {
  const { akhandpatt, autoplayToggle, defaultPaneId } = useStoreState(
    (state) => state.userSettings,
  );
  const { setAkhandpatt, setAutoplayToggle } = useStoreActions((state) => state.userSettings);
  const {
    activePaneId,
    shabadOverview,
    isMiscSlide,
    miscSlideText,
    isAnnouncement,
    isSundarGutkaBani,
    isCeremonyBani,
    ceremonyId,
    pane1,
    pane2,
    pane3,
  } = useStoreState((state) => state.navigator);
  const {
    setIsMiscSlide,
    setMiscSlideText,
    setIsAnnouncement,
    setIsSundarGutkaBani,
    setIsCeremonyBani,
    setCeremonyId,
    setPane1,
    setPane2,
    setPane3,
  } = useStoreActions((state) => state.navigator);

  const addMiscSlide = (givenText) => {
    if (isAnnouncement) {
      setIsAnnouncement(false);
    }
    if (!isMiscSlide) {
      if (akhandpatt) {
        setAkhandpatt(false);
      }
      if (autoplayToggle) {
        setAutoplayToggle(false);
      }
      setIsMiscSlide(true);
    }
    if (miscSlideText !== givenText) {
      setMiscSlideText(givenText);
    }
  };

  const displayWaheguruSlide = ({ openedFrom }) => {
    addMiscSlide(insertSlide.slideStrings.waheguru);
    analytics.trackEvent({
      category: 'display',
      action: 'waheguru-slide',
      label: `Opened from: ${openedFrom}`,
    });
  };

  const displayMoolMantraSlide = ({ openedFrom }) => {
    addMiscSlide(insertSlide.slideStrings.moolMantra);
    analytics.trackEvent({
      category: 'display',
      action: 'moool-mantra-slide',
      label: `Opened from: ${openedFrom}`,
    });
  };

  const displayBlankViewer = ({ openedFrom }) => {
    addMiscSlide('');
    analytics.trackEvent({
      category: 'display',
      action: 'empty-slide',
      label: `Opened from: ${openedFrom}`,
    });
  };

  const displayAnandSahibBhog = ({ openedFrom, paneId = null }) => {
    // A slide stays up until the target pane can take over with a real verse.
    const covered = isMiscSlide || shabadOverview;
    if (!covered && isSundarGutkaBani) {
      setIsSundarGutkaBani(false);
    }
    if (!covered && ceremonyId !== 3) {
      setCeremonyId(3);
    }
    if (!covered && !isCeremonyBani) {
      setIsCeremonyBani(true);
    }
    const id = paneId || defaultPaneId || 1;
    const pane = { 1: pane1, 2: pane2, 3: pane3 }[id];
    const content = i18n.t('MULTI_PANE.SHABAD');
    const same = pane.baniType === 'ceremony' && pane.activeShabad === 3;
    const live = (activePaneId || defaultPaneId || 1) === id;
    if (same && live && pane.content === content && !covered) return;
    const selection = {
      ...(same ? {} : { activeVerse: '', versesRead: [], homeVerse: false }),
      verseRequest: (pane.verseRequest || 0) + 1,
    };
    switch (id) {
      case 1:
        setPane1({
          ...pane1,
          content: i18n.t('MULTI_PANE.SHABAD'),
          baniType: 'ceremony',
          activeShabad: 3,
          ...selection,
        });
        break;
      case 2:
        setPane2({
          ...pane2,
          content: i18n.t('MULTI_PANE.SHABAD'),
          baniType: 'ceremony',
          activeShabad: 3,
          ...selection,
        });
        break;
      case 3:
        setPane3({
          ...pane3,
          content: i18n.t('MULTI_PANE.SHABAD'),
          baniType: 'ceremony',
          activeShabad: 3,
          ...selection,
        });
        break;
      default:
        break;
    }
    analytics.trackEvent({
      category: 'ceremony',
      action: 'anand-sahib-bhog',
      label: `Opened from: ${openedFrom}`,
    });
  };

  return {
    displayWaheguruSlide,
    displayMoolMantraSlide,
    displayBlankViewer,
    displayAnandSahibBhog,
  };
};
