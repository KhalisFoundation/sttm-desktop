import { useStore, useStoreState, useStoreActions } from 'easy-peasy';
import React, { useState, useEffect, useRef } from 'react';
import PropTypes from 'prop-types';

import isOnline from 'is-online';
import Noty from 'noty';
import { ipcRenderer } from 'electron';

import BaniControllerItem from './BaniControllerItem';
import { Overlay } from '../../../common/sttm-ui';

import {
  getBaniControllerItems,
  generateQrCode,
  shareSync,
  getControllerFontSizes,
} from '../utils';

import { useNewShabad } from '../../../navigator/search/hooks/use-new-shabad';

import QrCode from './QrCode';

import ConnectionSwitch from './ConnectionSwitch';
import ZoomController from './ZoomController';
import useSocketListeners from '../hooks/use-socket-listeners';
import updateMultipane from '../../../navigator/search/utils/update-multipane';
import { i18n } from '../../../common/i18n';

const remote = require('@electron/remote');

const analytics = remote.getGlobal('analytics');
const { tryConnection, onEnd, onStatusChange } = shareSync;

// When Sync's session ended and getting a new code fails, how long it waits
// before each further try.
const NEW_CODE_RETRY_DELAYS_MS = [5000, 15000, 30000, 60000];

const BaniController = ({ onScreenClose, className }) => {
  const title = 'Mobile device sync';
  const canvasRef = useRef(null);

  const changeActiveShabad = useNewShabad();
  const updatePane = updateMultipane();

  // Local State
  const [codeLabel, setCodeLabel] = useState('');
  const [isFetchingCode, setFetchingCode] = useState(false);
  const [isAdminPinVisible, setAdminPinVisibility] = useState(true);
  const [socketData, setSocketData] = useState(null);

  // Store State
  const { isListeners, overlayScreen } = useStoreState((state) => state.app);
  const { setOverlayScreen, setListeners } = useStoreActions((actions) => actions.app);

  const { adminPin, code, isConnected } = useStoreState((state) => state.baniController);
  const { setAdminPin, setCode, setConnection } = useStoreActions(
    (actions) => actions.baniController,
  );

  const {
    activeShabad,
    activeShabadId,
    activeVerseId,
    homeVerse,
    ceremonyId,
    sundarGutkaBaniId,
    isSundarGutkaBani,
    isCeremonyBani,
    isMiscSlide,
    miscSlideText,
    isMiscSlideGurmukhi,
    isAnnouncement,
    savedCrossPlatformId,
    lineNumber,
  } = useStoreState((state) => state.navigator);

  const {
    setIsSundarGutkaBani,
    setSundarGutkaBaniId,
    setIsCeremonyBani,
    setCeremonyId,
    setIsMiscSlide,
    setMiscSlideText,
    setIsMiscSlideGurmukhi,
    setIsAnnouncement,
    setSavedCrossPlatformId,
    setLineNumber,
  } = useStoreActions((state) => state.navigator);

  const userSettings = useStoreState((state) => state.userSettings);
  const { baniLength } = userSettings;

  const fontSizes = getControllerFontSizes(userSettings);

  // Setting a store value to what it already is breaks the store, so these
  // check the store as it is now: this can run after Sync's session ended
  // and the code was already cleared.
  const globalStore = useStore();
  const clearSync = () => {
    const { app, baniController } = globalStore.getState();
    if (app.isListeners) {
      setListeners(false);
    }
    if (baniController.isConnected) {
      setConnection(false);
    }
    if (baniController.code !== null) {
      setCode(null);
    }
    if (baniController.adminPin !== null) {
      setAdminPin(null);
    }
  };

  const showSyncError = (errorMessage) => {
    setCodeLabel(errorMessage);
    const { baniController } = globalStore.getState();
    if (baniController.code !== null) {
      setCode(null);
    }
    if (baniController.adminPin !== null) {
      setAdminPin(null);
    }
  };

  // Returns whether Sync got a code.
  // `silent`: Sync is connecting by itself, so a failure shows no error.
  // `sessionEnded`: it is replacing a code whose session is gone, so it says
  // why the code changed.
  const remoteSyncInit = async ({ silent = false, sessionEnded = false } = {}) => {
    let newCode = null;
    setFetchingCode(true);

    // 1. check onlineValue
    const onlineValue = await isOnline();
    if (onlineValue) {
      newCode = await tryConnection(silent);

      if (newCode) {
        const newAdminPin = Math.floor(1000 + Math.random() * 8999);

        // Clear an error left by an earlier attempt.
        setCodeLabel(sessionEnded ? i18n.t('TOOLBAR.SYNC_CONTROLLER.SESSION_ENDED') : '');
        setCode(newCode);
        setAdminPin(newAdminPin);

        generateQrCode(canvasRef.current, newCode);

        setConnection(true);
        setListeners(true);
        analytics.trackEvent({
          category: 'sync',
          action: 'syncStarted',
        });
        if (sessionEnded) {
          new Noty({
            type: 'warning',
            text: i18n.t('TOOLBAR.SYNC_CONTROLLER.SESSION_ENDED_NEW_CODE', { code: newCode }),
            timeout: 10000,
          }).show();
        }
      } else {
        // Don't nag with a modal on the automatic startup attempt (staging API
        // is often unreachable in dev); only surface errors for user-initiated sync.
        if (!silent) {
          showSyncError(i18n.t('TOOLBAR.SYNC_CONTROLLER.CODE_ERR'));
        }
        analytics.trackEvent({
          category: 'sync',
          action: i18n.t('TOOLBAR.SYNC_CONTROLLER.CODE_ERR'),
          label: 'error',
        });
      }
    } else if (!silent) {
      showSyncError(i18n.t('TOOLBAR.SYNC_CONTROLLER.INTERNET_ERR'));
    }

    setFetchingCode(false);
    return newCode !== null;
  };

  // Replaces a code whose session is gone. If that fails, it tries again a few
  // times, waiting longer each time. Turning Sync on by hand cancels the wait.
  const retryTimerRef = useRef(null);
  const replaceCode = async (retries = 0) => {
    if (await remoteSyncInit({ silent: true, sessionEnded: true })) {
      return;
    }
    if (retries < NEW_CODE_RETRY_DELAYS_MS.length) {
      setCodeLabel(i18n.t('TOOLBAR.SYNC_CONTROLLER.SESSION_ENDED_RETRYING'));
      retryTimerRef.current = setTimeout(
        () => replaceCode(retries + 1),
        NEW_CODE_RETRY_DELAYS_MS[retries],
      );
    } else {
      showSyncError(i18n.t('TOOLBAR.SYNC_CONTROLLER.CODE_ERR'));
      new Noty({
        type: 'error',
        text: i18n.t('TOOLBAR.SYNC_CONTROLLER.CODE_ERR'),
        timeout: 10000,
      }).show();
    }
  };

  const syncToggle = async () => {
    clearTimeout(retryTimerRef.current);
    if (isConnected) {
      // TODO: Needs to remove this DOM interaction
      document.body.classList.remove('controller-on');
      setListeners(false);
      setConnection(false);
      onEnd(code);
      setCode(null);
      setAdminPin(null);
      // A "reconnecting" or "session ended" message is about the old code.
      setCodeLabel('');
      analytics.trackEvent({
        category: 'sync',
        action: 'syncStopped',
      });
    } else {
      await remoteSyncInit();
    }
  };

  // The socket dropped, came back, or lost its session (see share-sync).
  const onSyncStatus = (status) => {
    if (status === 'reconnecting') {
      setCodeLabel(i18n.t('TOOLBAR.SYNC_CONTROLLER.RECONNECTING'));
    } else if (status === 'connected') {
      setCodeLabel('');
    } else if (status === 'gone') {
      // Stop showing the dead code, and get a new one as turning Sync off
      // and on does.
      document.body.classList.remove('controller-on');
      clearSync();
      const canvas = canvasRef.current;
      if (canvas) {
        canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
      }
      replaceCode();
    }
  };
  // share-sync keeps one listener; this ref hands it the latest render's.
  const syncStatusRef = useRef(onSyncStatus);
  syncStatusRef.current = onSyncStatus;

  const toggleLockScreen = () => {
    if (overlayScreen !== 'lock-screen') {
      setOverlayScreen('lock-screen');
    }
    analytics.trackEvent({
      category: 'sync',
      action: 'lockScreen',
      label: 'lockScreen button clicked',
    });
  };

  useEffect(() => {
    onStatusChange((status) => syncStatusRef.current(status));
    // Automatic startup connect — stay silent if the sync server is unreachable.
    remoteSyncInit({ silent: true });
    return () => clearTimeout(retryTimerRef.current);
  }, []);

  useEffect(() => {
    if (isListeners && adminPin) {
      if (window.socket) {
        window.socket.on('data', (data) => {
          setSocketData(data);
        });
      }
    }
  }, [isListeners, adminPin]);

  useEffect(() => {
    ipcRenderer.on('bani-controller-data', (event, data) => {
      setSocketData({
        host: 'local-ipc',
        type: data.type,
        ...data,
      });
    });

    return () => {
      ipcRenderer.removeAllListeners('bani-controller-data');
    };
  }, []);

  useEffect(() => {
    useSocketListeners(
      socketData,
      changeActiveShabad,
      adminPin,
      activeShabad,
      activeShabadId,
      activeVerseId,
      homeVerse,
      ceremonyId,
      sundarGutkaBaniId,
      fontSizes,
      baniLength,
      // mangalPosition,
      isSundarGutkaBani,
      isCeremonyBani,
      savedCrossPlatformId,
      setIsCeremonyBani,
      setIsSundarGutkaBani,
      setSundarGutkaBaniId,
      setCeremonyId,
      isMiscSlide,
      miscSlideText,
      isMiscSlideGurmukhi,
      setIsMiscSlide,
      setMiscSlideText,
      setIsMiscSlideGurmukhi,
      setSavedCrossPlatformId,
      lineNumber,
      setLineNumber,
      updatePane,
      isAnnouncement,
      setIsAnnouncement,
    );
  }, [socketData]);

  const baniControllerItems = getBaniControllerItems({
    code,
    adminPin,
    isAdminPinVisible,
    setAdminPinVisibility,
    toggleLockScreen,
  });

  return (
    <Overlay onScreenClose={onScreenClose} className={className}>
      <div className="addon-wrapper sync-wrapper overlay-ui ui-sync-button">
        <ZoomController />
        <div className="sync overlay-ui ui-sync-button">
          <header className="sync-header" data-key="MOBILE_DEVICE_SYNC">
            {title}
          </header>
          <div className={`sync-content-wrapper ${isFetchingCode ? 'loading' : ''}`}>
            <div className="sync-content">
              {isFetchingCode ? (
                <div className="sttm-loader" />
              ) : (
                <>
                  <div className="sync-code-label">
                    {codeLabel || i18n.t('TOOLBAR.SYNC_CONTROLLER.UNIQUE_CODE_LABEL')}
                  </div>

                  <div className="sync-code-num"> {code || '...'} </div>

                  {baniControllerItems.map((item) => (
                    <BaniControllerItem key={item.title} {...item} />
                  ))}

                  <ConnectionSwitch isConnected={isConnected} syncToggle={syncToggle} />
                </>
              )}
            </div>

            <QrCode canvasRef={canvasRef} />
          </div>
        </div>
      </div>
    </Overlay>
  );
};

BaniController.propTypes = {
  onScreenClose: PropTypes.func,
  className: PropTypes.string,
};

export default BaniController;
