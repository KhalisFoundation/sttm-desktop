import React from 'react';
import { useStoreState, useStoreActions } from 'easy-peasy';

const MinimizeToggle = () => {
  const { minimizedBySingleDisplay } = useStoreState((state) => state.navigator);
  const { setMinimizedBySingleDisplay } = useStoreActions((state) => state.navigator);

  return (
    <span
      className="single-display-toggle"
      onClick={() => setMinimizedBySingleDisplay(!minimizedBySingleDisplay)}
    >
      <i className={`fa fa-window-${minimizedBySingleDisplay ? 'maximize' : 'minimize'}`}></i>
    </span>
  );
};

export default MinimizeToggle;
