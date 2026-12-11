import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useStoreActions, useStoreState } from 'easy-peasy';
import { ipcRenderer } from 'electron';
import { Virtuoso } from 'react-virtuoso';
import isOnline from 'is-online';

import banidb from '../../../common/constants/banidb';
import { prepareSearch } from '../../../banidb';
import { filters, searchShabads } from '../../utils';
import { retrieveFilterOption } from '../utils';
import { SilenceDetector, createAudioAnalyser } from './silence';

import { classNames } from '../../../common/utils';
import {
  IconButton,
  InputBox,
  FilterDropdown,
  SearchResults,
  FilterTag,
  VoiceWave,
} from '../../../common/sttm-ui';
import { GurmukhiKeyboard } from './GurmukhiKeyboard';
import { useNewShabad } from '../hooks/use-new-shabad';
import { i18n } from '../../../common/i18n';
import { track, trackShabadOpen } from '../../../common/analytics';

const remote = require('@electron/remote');
const prodConfig = require('../../../../../config.prod.json');

const analytics = remote.getGlobal('analytics');

// How long typing must pause before a search runs.
const QUERY_DELAY_MS = 50;
const SHORT_QUERY_DELAY_MS = 600;

const SearchContent = () => {
  const changeActiveShabad = useNewShabad();

  const {
    currentLanguage,
    searchData,
    currentWriter,
    currentRaag,
    currentSource,
    searchQuery,
    currentSearchType,
    shortcuts,
    searchShabadsCount,
  } = useStoreState((state) => state.navigator);
  const {
    setCurrentWriter,
    setCurrentRaag,
    setCurrentSource,
    setSearchQuery,
    setShortcuts,
    setSearchShabadsCount,
    setSearchData,
    setCurrentSearchType,
    setCurrentLanguage,
  } = useStoreActions((state) => state.navigator);

  // Local State
  const [databaseProgress, setDatabaseProgress] = useState(1);
  const [query, setQuery] = useState('');
  const [writerArray, setWriterArray] = useState([]);
  const [raagArray, setRaagArray] = useState([]);
  const [sourceArray, setSourceArray] = useState([]);
  const [searchResultsCount, setSearchResultsCount] = useState(40);
  const [isConnected, setIsConnected] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [mediaRecorder, setMediaRecorder] = useState(null);
  const [audioStream, setAudioStream] = useState(null);
  const [isTranscriptLoading, setIsTranscriptLoading] = useState(false);
  const [searchPending, setSearchPending] = useState(true);
  const [microphonePermissionStatus, setMicrophonePermissionStatus] = useState('unknown');

  let loadMoreTimeout = null;

  const sourcesObj = banidb.SOURCE_TEXTS;
  const writersObj = banidb.WRITER_TEXTS;
  const raagsObj = banidb.RAAG_TEXTS;

  const audioContextRef = useRef(null);
  const silenceDetectorRef = useRef(null);
  const mediaRecorderRef = useRef(null);
  const recordingChunksRef = useRef(null);

  const isShowFiltersTag =
    currentWriter !== 'all' || currentRaag !== 'all' || currentSource !== 'all';
  // Gurmukhi Keyboard
  const [keyboardOpenStatus, setKeyboardOpenStatus] = useState(false);
  const HandleKeyboardToggle = () => {
    setKeyboardOpenStatus(!keyboardOpenStatus);
    analytics.trackEvent({
      category: 'search',
      action: 'gurmukhi-keyboard-open',
      value: keyboardOpenStatus ? 'open' : 'close',
    });
  };

  const loadMoreSearchResults = useCallback(() => {
    if (searchPending) {
      setSearchPending(false);
      if (loadMoreTimeout) {
        clearTimeout(loadMoreTimeout);
      }
      loadMoreTimeout = setTimeout(() => {
        setSearchResultsCount(searchResultsCount + 20);
        searchShabads(query, currentSearchType, currentSource, searchResultsCount).then((rows) => {
          if (searchData.length < rows.length) {
            setSearchPending(true);
            analytics.trackEvent({
              category: 'search',
              action: 'load-more-search-results',
              value: rows.length,
            });
          }
          return query && rows.length && setSearchData(rows);
        });
      }, 200);
    }
  }, [searchPending, searchData, currentSearchType, currentSource, query, searchResultsCount]);

  const mapVerseItems = (searchedShabadsArray) =>
    searchedShabadsArray
      ? searchedShabadsArray.map((verse) => ({
          ang: verse.PageNo,
          raag: verse.Raag ? verse.Raag.RaagEnglish : '',
          shabadId: verse.Shabads[0].ShabadID,
          source: verse.Source ? verse.Source.SourceEnglish : '',
          sourceId: verse.Source ? verse.Source.SourceID : '',
          verse: verse.Gurmukhi,
          verseId: verse.ID,
          writer: verse.Writer ? verse.Writer.WriterEnglish : '',
        }))
      : [];

  const [filteredShabads, setFilteredShabads] = useState([]);

  const filterResults = (rows) =>
    filters(mapVerseItems(rows), currentWriter, currentRaag, currentSource, writerArray, raagArray);

  // The latest results and the query they are for. Kept apart from
  // filteredShabads, which catches up with a new search a little later.
  const resultsRef = useRef({ query: '', rows: [] });
  // The query Enter was pressed on before its results were in.
  const openWhenReadyRef = useRef(null);

  const openFirstOf = (rows) => {
    const shabads = filterResults(rows);
    if (shabads.length > 0) {
      // Takes { shabadId, verseId, verse } from the first shabad in search result
      const { shabadId, verseId, verse } = shabads[0];
      changeActiveShabad(shabadId, verseId, verse);
      trackShabadOpen('search-first-result', shabadId);
    }
  };

  // Refreshed every render, because results arrive after later renders.
  const handleResultsRef = useRef(null);
  handleResultsRef.current = (resultsQuery, rows) => {
    resultsRef.current = { query: resultsQuery, rows };
    if (openWhenReadyRef.current === resultsQuery) {
      openWhenReadyRef.current = null;
      openFirstOf(rows);
    }
  };

  const openFirstResult = () => {
    if (query.length > 0) {
      if (query === searchQuery && query === resultsRef.current.query) {
        openFirstOf(resultsRef.current.rows);
      } else {
        // The list is still an earlier search's: search what is in the box
        // now, and open its first result when it arrives.
        openWhenReadyRef.current = query;
        setSearchQuery(query);
        setSearchResultsCount(40);
      }
    }
    analytics.trackEvent({
      category: 'search',
      action: 'open-first-result',
      value: query,
    });
  };

  const getPlaceholder = () => {
    if (databaseProgress < 1) {
      return i18n.t('DATABASE.DOWNLOADING');
    }
    if (currentSearchType === 3) {
      return i18n.t('SEARCH.PLACEHOLDER_ENGLISH');
    }
    return i18n.t('SEARCH.PLACEHOLDER_GURMUKHI');
  };

  useEffect(() => {
    setSearchPending(true);
    setFilteredShabads(filterResults(searchData));
  }, [searchData, currentWriter, currentRaag, currentSource]);

  // checks if keyboard shortcut is fired then it invokes the function
  useEffect(() => {
    if (shortcuts.openFirstResult) {
      openFirstResult();
      setShortcuts({
        ...shortcuts,
        openFirstResult: false,
      });
    }
  }, [shortcuts]);

  useEffect(() => {
    if (searchQuery.length === 0) {
      setFilteredShabads([]);
      resultsRef.current = { query: '', rows: [] };
    }
  }, [searchQuery]);

  // Waits until typing settles, so one search with no results sends one event.
  useEffect(() => {
    if (searchQuery.length < 2 || filteredShabads.length > 0 || databaseProgress < 1) {
      return undefined;
    }
    const timeoutId = setTimeout(() => {
      track('search', 'search-no-results', currentSearchType, searchQuery.length);
    }, 2000);
    return () => clearTimeout(timeoutId);
  }, [searchQuery, filteredShabads]);

  useEffect(() => {
    if (searchShabadsCount !== filteredShabads.length) {
      setSearchShabadsCount(filteredShabads.length);
    }
  }, [filteredShabads]);

  // Get broad searches ready in idle time. On a first run this fires before the
  // downloaded database is unzipped, so there the first search does it instead.
  useEffect(() => {
    if (databaseProgress >= 1) {
      prepareSearch();
    }
  }, [databaseProgress]);

  ipcRenderer.on('database-progress', (data) => {
    const { percent } = JSON.parse(data);
    setDatabaseProgress(percent);
  });

  useEffect(() => {
    // Typing on cancels an Enter still waiting for results.
    if (openWhenReadyRef.current !== query) {
      openWhenReadyRef.current = null;
    }
    // One or two letters match tens of thousands of lines, and on a slow
    // computer that search blocks typing. Run it only once typing pauses, so
    // typing on to three or more letters skips it. Ang numbers stay instant.
    const typed = query.replace(/\s+/g, '');
    const isShortQuery = typed.length > 0 && typed.length < 3 && !/^\d+$/.test(typed);
    const timeoutId = setTimeout(
      () => {
        if (query !== searchQuery) {
          setSearchQuery(query);
          setSearchResultsCount(40);
        }
      },
      isShortQuery ? SHORT_QUERY_DELAY_MS : QUERY_DELAY_MS,
    );
    return () => {
      clearTimeout(timeoutId);
    };
  }, [query]);

  useEffect(() => {
    const wData = retrieveFilterOption(writersObj, 'writer');
    wData.then((d) => {
      setWriterArray(d);
    });
    const rData = retrieveFilterOption(raagsObj, 'raag');
    rData.then((d) => {
      setRaagArray(d);
    });
    const sData = retrieveFilterOption(sourcesObj, 'source');
    sData.then((d) => {
      setSourceArray(d);
    });
  }, []);

  const checkMicrophonePermission = async () => {
    try {
      ipcRenderer.send('get-media-access-status', 'microphone');
      const permission = await navigator.permissions.query({ name: 'microphone' });
      return permission.state;
    } catch (error) {
      console.error('Error checking microphone permission:', error);
      return 'unknown';
    }
  };

  useEffect(() => {
    const checkOnlineStatus = async () => {
      try {
        const onlineValue = await isOnline();
        setIsConnected(onlineValue);
      } catch (error) {
        setIsConnected(false);
      }
    };

    checkOnlineStatus();
    checkMicrophonePermission();
  }, []);

  const requestMicrophonePermission = () =>
    new Promise((resolve) => {
      const handlePermissionResponse = (event, status) => {
        ipcRenderer.removeListener('media-access-status', handlePermissionResponse);
        resolve(status);
      };

      ipcRenderer.on('media-access-status', handlePermissionResponse);
      ipcRenderer.send('get-media-access-status', 'microphone');
    });

  const stopRecording = async () => {
    const recorder = mediaRecorderRef.current || mediaRecorder;

    if (recorder && recorder.state !== 'inactive') {
      if (recorder.state === 'recording') {
        recorder.requestData();
      }
      recorder.stop();
    }

    if (silenceDetectorRef.current) {
      silenceDetectorRef.current.stop();
      silenceDetectorRef.current.destroy();
      silenceDetectorRef.current = null;
    }

    setIsRecording(false);
    setAudioStream(null);

    analytics.trackEvent({
      category: 'search',
      action: 'voice-search',
      label: 'stop-recording',
    });
  };

  const startRecording = async () => {
    try {
      const permissionStatus = await requestMicrophonePermission();
      setMicrophonePermissionStatus(permissionStatus);

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      const recorder = new MediaRecorder(stream);
      const chunks = [];

      mediaRecorderRef.current = recorder;
      recordingChunksRef.current = chunks;

      setAudioStream(stream);

      const { audioContext, analyser } = createAudioAnalyser(stream);
      audioContextRef.current = audioContext;

      const silenceDetector = new SilenceDetector(
        analyser,
        {
          onSilenceDetected: () => {
            stopRecording();
          },
        },
        {
          threshold: 0.03,
          durationMs: 1500,
        },
      );
      silenceDetectorRef.current = silenceDetector;

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) {
          chunks.push(e.data);
          recordingChunksRef.current = chunks;
        }
      };

      recorder.onstop = async () => {
        const finalChunks = recordingChunksRef.current || chunks;

        if (!finalChunks || finalChunks.length === 0) {
          console.warn('No audio data collected');
          setIsTranscriptLoading(false);
          setAudioStream(null);
          mediaRecorderRef.current = null;
          recordingChunksRef.current = null;
          return;
        }

        const audioBlob = new Blob(finalChunks, { type: 'audio/wav' });
        const reader = new FileReader();

        setIsTranscriptLoading(true);

        reader.onload = async () => {
          const base64Audio = reader.result.toString().split(',')[1];

          try {
            const response = await fetch(prodConfig.AUDIO_TRANSCRIPT_API, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                audioData: base64Audio,
                apiKey: prodConfig.AUDIO_TRANSCRIPT_API_KEY,
              }),
            });

            const data = await response.json();

            if (data.status === 'success') {
              const decodedText = data.transcriptInitials.ascii;
              if (currentSearchType !== 1) {
                setCurrentSearchType(1);
              }
              if (currentLanguage !== 'gr') {
                setCurrentLanguage('gr');
              }
              setQuery(decodedText);
              analytics.trackEvent({
                category: 'search',
                action: 'voice-search',
                label: 'transcript-success',
                value: data.transcriptInitials,
              });
            } else {
              console.error('Error:', data.message);
              analytics.trackEvent({
                category: 'search',
                action: 'voice-search',
                label: 'transcript-error',
                value: data.message,
              });
            }

            setIsTranscriptLoading(false);
          } catch (error) {
            console.error('Network Error:', error.message);
            analytics.trackEvent({
              category: 'search',
              action: 'voice-search',
              label: 'network-error',
              value: error.message,
            });

            setIsTranscriptLoading(false);
          }
        };

        reader.readAsDataURL(audioBlob);

        stream.getTracks().forEach((mediaTrack) => mediaTrack.stop());
        setAudioStream(null);

        mediaRecorderRef.current = null;
        recordingChunksRef.current = null;
      };

      setMediaRecorder(recorder);
      recorder.start();
      silenceDetector.start();
      setIsRecording(true);

      analytics.trackEvent({
        category: 'search',
        action: 'voice-search',
        label: 'start-recording',
      });
    } catch (error) {
      const errorMessage =
        i18n.t(`MICROPHONE_ERROR.${error.name}`) || i18n.t('MICROPHONE_ERROR.default');

      analytics.trackEvent({
        category: 'search',
        action: 'voice-search',
        label: error.name,
        value: error.message,
      });

      // eslint-disable-next-line no-alert
      alert(errorMessage);
    }
  };

  const handleMicClick = async () => {
    if (isRecording) {
      stopRecording();
    } else {
      startRecording();
    }
  };

  useEffect(
    () => () => {
      if (silenceDetectorRef.current) {
        silenceDetectorRef.current.destroy();
      }
      if (audioContextRef.current) {
        audioContextRef.current.close().catch(() => {});
      }
    },
    [],
  );

  return (
    <div className="search-content-container">
      <div className="search-content">
        {(() => {
          if (isRecording && audioStream) {
            return (
              <div className="waveform-container">
                <VoiceWave
                  stream={audioStream}
                  isRecording={isRecording}
                  handleMicClick={handleMicClick}
                  width={200}
                  height={30}
                  barColor="#007bff"
                />
              </div>
            );
          }

          if (isTranscriptLoading) {
            return (
              <input
                className="input-box"
                type="search"
                placeholder="⏳ Processing audio..."
                disabled={true}
                readOnly
              />
            );
          }

          return (
            <InputBox
              placeholder={getPlaceholder()}
              disabled={databaseProgress < 1}
              className={`${currentLanguage === 'gr' ? 'gurmukhi' : 'english'} mousetrap`}
              databaseProgress={databaseProgress}
              query={query}
              setQuery={setQuery}
              onResults={(resultsQuery, rows) => handleResultsRef.current(resultsQuery, rows)}
            />
          );
        })()}
        <div className="input-buttons">
          {isConnected && (
            <IconButton
              icon={isRecording ? 'fa fa-stop' : 'fa fa-microphone'}
              onClick={handleMicClick}
              style={{
                opacity: microphonePermissionStatus === 'denied' ? 0.5 : 1,
                cursor: microphonePermissionStatus === 'denied' ? 'not-allowed' : 'pointer',
              }}
            />
          )}
          {currentLanguage !== 'en' && (
            <IconButton icon="fa fa-keyboard-o" onClick={HandleKeyboardToggle} />
          )}
        </div>
      </div>
      <div id="search-bg">
        <div
          id="db-download-progress"
          style={{
            width: `${databaseProgress * 100}%`,
            height: databaseProgress < 1 ? '2px' : '0px',
          }}
        ></div>
      </div>
      {keyboardOpenStatus && currentLanguage !== 'en' && (
        <GurmukhiKeyboard searchType={currentSearchType} query={query} setQuery={setQuery} />
      )}
      <div className="search-result-controls">
        {isShowFiltersTag && (
          <div className="filter-tag--container">
            {currentWriter !== 'all' && (
              <FilterTag
                close={() => {
                  setCurrentWriter('all');
                  analytics.trackEvent({
                    category: 'search',
                    action: 'remove-filter',
                    label: 'writer',
                    value: currentWriter,
                  });
                }}
                title={currentWriter}
                filterType={i18n.t('SEARCH.WRITER')}
              />
            )}
            {currentRaag !== 'all' && (
              <FilterTag
                close={() => {
                  setCurrentRaag('all');
                  analytics.trackEvent({
                    category: 'search',
                    action: 'remove-filter',
                    label: 'raag',
                    value: currentRaag,
                  });
                }}
                title={currentRaag}
                filterType={i18n.t('SEARCH.RAAG')}
              />
            )}
            {currentSource !== 'all' && (
              <FilterTag
                close={() => {
                  setCurrentSource('all');
                  analytics.trackEvent({
                    category: 'search',
                    action: 'remove-filter',
                    label: 'source',
                    value: currentSource,
                  });
                }}
                title={i18n.t(`SEARCH.SOURCES.${sourcesObj[currentSource]}.TEXT`)}
                filterType={i18n.t('SEARCH.SOURCE')}
              />
            )}
          </div>
        )}
        <div className="filters">
          <span className="filters-label">Filter by </span>
          <FilterDropdown
            title="Writer"
            onChange={(event) => {
              setCurrentWriter(event.target.value);
              analytics.trackEvent({
                category: 'search',
                action: 'set-filter',
                label: 'writer',
                value: event.target.value,
              });
            }}
            optionsArray={writerArray}
            currentValue={currentWriter}
          />
          <FilterDropdown
            title="Raag"
            onChange={(event) => {
              setCurrentRaag(event.target.value);
              analytics.trackEvent({
                category: 'search',
                action: 'set-filter',
                label: 'raag',
                value: event.target.value,
              });
            }}
            optionsArray={raagArray}
            currentValue={currentRaag}
          />
          <FilterDropdown
            title="Source"
            onChange={(event) => {
              setCurrentSource(event.target.value);
              analytics.trackEvent({
                category: 'search',
                action: 'set-filter',
                label: 'source',
                value: event.target.value,
              });
            }}
            optionsArray={sourceArray}
            currentValue={currentSource}
          />
        </div>
      </div>
      <div className={classNames('search-results', isShowFiltersTag && 'filter-applied')}>
        <div className="verse-block">
          <Virtuoso
            data={filteredShabads}
            overscan={200}
            endReached={loadMoreSearchResults}
            itemContent={(index, { ang, shabadId, sourceId, verse, verseId, writer, raag }) => (
              <SearchResults
                key={index}
                ang={ang}
                searchType={currentSearchType}
                onClick={(...args) => {
                  track('search', 'search-result-click', currentSearchType, index + 1);
                  trackShabadOpen('search', shabadId);
                  changeActiveShabad(...args);
                }}
                shabadId={shabadId}
                raag={raag}
                sourceId={sourceId}
                searchQuery={searchQuery}
                verse={verse}
                verseId={verseId}
                writer={writer}
                currentLanguage={currentLanguage}
              />
            )}
          ></Virtuoso>
        </div>
      </div>
    </div>
  );
};

export default SearchContent;
