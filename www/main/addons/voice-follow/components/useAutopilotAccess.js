import { useStoreState } from 'easy-peasy';
import { accessFor } from '../access';

// Whether the Khalis Autopilot tab is offered in the search pane, and what it shows (see access.js).
// The tab shows where Autopilot is offered, unless it is switched off in Settings.
const useAutopilotAccess = () => {
  const { autopilotLevel, autopilotRequest, userToken } = useStoreState((state) => state.app);
  const { voiceFollowEnabled } = useStoreState((state) => state.userSettings);
  const access = accessFor(autopilotLevel, !!userToken, autopilotRequest);
  return { access, showAutopilot: voiceFollowEnabled !== false && access !== 'off' };
};

export default useAutopilotAccess;
