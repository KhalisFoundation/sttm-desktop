import React from 'react';

import Pane from '../../../common/sttm-ui/pane/Pane';
import { DataLayer } from '../state-manager/DataLayer';
import reducer, { initialState } from '../state-manager/reducer';
import { MiscContent } from './MiscContent';
import { MiscFooter } from './MiscFooter';
import { MiscHeader } from './MiscHeader';

export const MiscPane = () => {
  const paneRef = React.createRef();

  // The footer is given as it is, never wrapped in a function made here: that would be a new
  // component at every render, and its buttons would be replaced under the sevadaar's mouse (a
  // button replaced between press and release does not get the click).
  return (
    <div className="pane-container misc-pane" ref={paneRef}>
      <DataLayer initialState={initialState} reducer={reducer}>
        <Pane header={MiscHeader} content={MiscContent} footer={MiscFooter} />
      </DataLayer>
    </div>
  );
};
