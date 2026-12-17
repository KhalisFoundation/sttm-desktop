import { useStore, useStoreState, useStoreActions } from 'easy-peasy';
import React, { useState, useEffect, useRef } from 'react';
import PropTypes from 'prop-types';

import isOnline from 'is-online';
import Noty from 'noty';
import qrCode from 'qrcode';
import { ipcRenderer, clipboard } from 'electron';

import BaniControllerItem from './BaniControllerItem';
import { Overlay } from '../../../common/sttm-ui';
import {
  startLocalSync,
  stopLocalSync,
  onLocalMessage,
  onLocalSyncChange,
} from '../utils/local-sync';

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
  // Local network sync (see utils/local-sync)
  const [localSync, setLocalSync] = useState(window.localSync || null);
  const [localError, setLocalError] = useState('');
  const [localDevices, setLocalDevices] = useState(0);
  const controllerQrRef = useRef(null);
  const viewerQrRef = useRef(null);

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

  // `sessionEnded`: Sync is getting a new code by itself because the old
  // one's session is gone, so it says why the code changed.
  const sendScreenLocally = () => {
    if (!window.localSync) return;
    let type = 'shabad';
    let id = activeShabadId;
    let highlight = parseInt(activeVerseId, 10);
    let homeId = parseInt(homeVerse, 10);
    const extra = {};
    if (ceremonyId) {
      type = 'ceremony';
      id = ceremonyId;
      highlight = undefined;
      homeId = undefined;
    }
    if (sundarGutkaBaniId) {
      type = 'bani';
      id = sundarGutkaBaniId;
      highlight = undefined;
      homeId = undefined;
      extra.baniLength = baniLength;
    }
    if (!id) return;
    window.localSync.host.send({
      host: 'sttm-desktop',
      type,
      id,
      shabadid: id, // @deprecated
      highlight: Number.isNaN(highlight) ? undefined : highlight,
      homeId: Number.isNaN(homeId) ? undefined : homeId,
      verseChange: false,
      ...extra,
    });
  };

  const startLocal = (newCode = false) => {
    try {
      setLocalError('');
      setLocalSync(startLocalSync({ newCode }));
      sendScreenLocally();
    } catch (error) {
      setLocalSync(null);
      setLocalError(
        error.message === 'NO_NETWORK'
          ? "This computer isn't connected to a local network."
          : `Couldn't start local network sync: ${error.message}`,
      );
    }
  };

  const stopLocal = () => {
    stopLocalSync();
    setLocalSync(null);
    setLocalDevices(0);
  };

  const remoteSyncInit = async (sessionEnded = false) => {
    setFetchingCode(true);

    // 1. check onlineValue
    const onlineValue = await isOnline();
    if (onlineValue) {
      const newCode = await tryConnection(sessionEnded);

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
        showSyncError(i18n.t('TOOLBAR.SYNC_CONTROLLER.CODE_ERR'));
        analytics.trackEvent({
          category: 'sync',
          action: i18n.t('TOOLBAR.SYNC_CONTROLLER.CODE_ERR'),
          label: 'error',
        });
      }
    } else {
      showSyncError(i18n.t('TOOLBAR.SYNC_CONTROLLER.INTERNET_ERR'));
    }

    setFetchingCode(false);
  };

  const syncToggle = async (forceConnect = false) => {
    if (isConnected && !forceConnect) {
      stopLocal();
      // TODO: Needs to remove this DOM interaction
      document.body.classList.remove('controller-on');
      setListeners(false);
      setConnection(false);
      onEnd(code);
      setCode(null);
      setAdminPin(null);
      analytics.trackEvent({
        category: 'sync',
        action: 'syncStopped',
      });
    } else {
      // Local network sync is on whenever Sync is: it doesn't need the
      // internet, so it starts even if getting an online code fails.
      if (!window.localSync) {
        startLocal();
      }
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
      remoteSyncInit(true);
    }
  };
  // share-sync keeps one listener; this ref hands it the latest render's.
  const syncStatusRef = useRef(onSyncStatus);
  syncStatusRef.current = onSyncStatus;

  // Devices that connect locally get the screen as it is now.
  const copyLink = (link) => {
    clipboard.writeText(link);
    new Noty({ type: 'success', text: 'Link copied', timeout: 2000 }).show();
  };

  useEffect(() => onLocalMessage((data, from) => setSocketData({ ...data, localFrom: from })), []);
  // The links switch to this computer's own pages once it serves them.
  useEffect(
    () => onLocalSyncChange((changed) => setLocalSync(changed ? { ...changed } : null)),
    [],
  );

  useEffect(() => {
    if (!localSync) return undefined;
    if (controllerQrRef.current) {
      qrCode.toCanvas(controllerQrRef.current, localSync.controllerLink, { width: 150, margin: 1 });
    }
    if (viewerQrRef.current) {
      qrCode.toCanvas(viewerQrRef.current, localSync.viewerLink, { width: 150, margin: 1 });
    }
    const timer = setInterval(() => setLocalDevices(localSync.host.peerCount), 2000);
    return () => clearInterval(timer);
  }, [localSync]);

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
    syncToggle(true);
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

          <div className="sync-local">
            <div className="sync-local-header">
              <div>
                <div className="sync-local-title">Local network</div>
                <div className="sync-local-desc">
                  Phones on the same Wi-Fi can also connect straight to this computer, without the
                  sync server. It has its own PIN.
                </div>
              </div>
            </div>
            {localError && <div className="sync-local-error">{localError}</div>}
            {localSync && (
              <>
                {localSync.pagesPort ? (
                  <div className="sync-local-name">
                    Or open{' '}
                    <strong>
                      sttm-{localSync.name}.local:{localSync.pagesPort}
                    </strong>{' '}
                    on a phone. No internet needed.
                  </div>
                ) : (
                  <div className="sync-local-name">
                    Or type <strong>{localSync.name}</strong> at{' '}
                    {localSync.pagesBase.replace(/^https?:\/\/(www\.)?/, '')}/sync or /control
                  </div>
                )}
                <div className="sync-local-codes">
                  <div className="sync-local-code">
                    <canvas ref={controllerQrRef} />
                    <div className="sync-local-label">Bani Controller</div>
                    <div className="sync-local-pin">
                      PIN <strong>{localSync.pin}</strong>
                    </div>
                    <button type="button" onClick={() => copyLink(localSync.controllerLink)}>
                      Copy link
                    </button>
                  </div>
                  <div className="sync-local-code">
                    <canvas ref={viewerQrRef} />
                    <div className="sync-local-label">Sangat Sync</div>
                    <div className="sync-local-pin">No PIN</div>
                    <button type="button" onClick={() => copyLink(localSync.viewerLink)}>
                      Copy link
                    </button>
                  </div>
                </div>
                <div className="sync-local-footer">
                  <span>
                    {localDevices} {localDevices === 1 ? 'device' : 'devices'} connected ·{' '}
                    {localSync.address.host}:{localSync.address.port}
                  </span>
                  <button type="button" onClick={() => startLocal(true)}>
                    New local code
                  </button>
                </div>
              </>
            )}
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
