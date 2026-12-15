const remote = require('@electron/remote');

const analytics = remote.getGlobal('analytics');

const handleRequestControl = (
  isPinCorrect,
  fontSizes,
  activeShabad,
  activeShabadId,
  activeVerseId,
  homeVerse,
  ceremonyId,
  sundarGutkaBaniId,
  baniLength,
  // mangalPosition,
  // Answers whoever asked: the online session by default, or one local device.
  reply = (message) => window.socket && window.socket.emit('data', message),
) => {
  // A wrong PIN mustn't hide the signal of a controller that's already connected.
  if (isPinCorrect) {
    document.body.classList.add('controller-on');
  }
  reply({
    host: 'sttm-desktop',
    type: 'response-control',
    success: isPinCorrect,
    settings: {
      fontSizes,
    },
  });
  // if Pin is correct and there is a shabad already in desktop, emit that shabad details.
  if (isPinCorrect) {
    const currentShabad = {
      id: activeShabadId,
      type: 'shabad',
      baniLength: '',
      // mangalPosition: '',
    };

    if (ceremonyId) {
      currentShabad.id = ceremonyId;
      currentShabad.type = 'ceremony';
    }
    if (sundarGutkaBaniId) {
      currentShabad.id = sundarGutkaBaniId;
      currentShabad.type = 'bani';
      currentShabad.baniLength = baniLength;
      // currentShabad.mangalPosition = mangalPosition;
    }
    let homeId;
    let highlight;

    if (currentShabad.id) {
      if (currentShabad.type === 'shabad') {
        highlight = activeVerseId;
        homeId = homeVerse;
      } else if (currentShabad.type === 'ceremony') {
        highlight = ceremonyId;
      } else if (currentShabad.type === 'bani') {
        highlight = sundarGutkaBaniId;
      }

      reply({
        type: currentShabad.type,
        host: 'sttm-desktop',
        id: currentShabad.id,
        shabadid: currentShabad.id, // @deprecated
        highlight: parseInt(highlight, 10),
        homeId: parseInt(homeId, 10),
        baniLength: currentShabad.baniLength,
        // mangalPosition: currentShabad.mangalPosition,
      });
    }
  }
  analytics.trackEvent({
    category: 'controller',
    action: 'connection',
    label: 'controller_connection_attempt',
    value: isPinCorrect ? 'Connection Succesfull' : 'Connection Failed',
  });
};

export default handleRequestControl;
