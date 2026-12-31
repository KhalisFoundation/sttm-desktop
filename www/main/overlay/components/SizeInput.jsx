import React from 'react';
import PropTypes from 'prop-types';

import { parseSize } from '../utils/parse-size';

// The size between the - and + buttons. What is typed is only used on Enter or when leaving
// the box, so a half-typed size never reaches the overlay; Escape puts the old size back.
const SizeInput = ({ label, value, settingObj, format, onCommit }) => {
  const [draft, setDraft] = React.useState(null);
  const cancelled = React.useRef(false);

  const finish = () => {
    const size = draft === null || cancelled.current ? null : parseSize(draft, settingObj);
    cancelled.current = false;
    setDraft(null);
    if (size !== null && size !== value) onCommit(size);
  };

  const handleKeyDown = (event) => {
    if (event.key !== 'Enter' && event.key !== 'Escape') return;
    cancelled.current = event.key === 'Escape';
    event.currentTarget.blur();
  };

  return (
    <input
      type="text"
      inputMode="decimal"
      aria-label={label}
      value={draft === null ? format(value, settingObj) : draft}
      onFocus={(event) => event.target.select()}
      onChange={(event) => setDraft(event.target.value)}
      onKeyDown={handleKeyDown}
      onBlur={finish}
    />
  );
};

SizeInput.propTypes = {
  label: PropTypes.string,
  value: PropTypes.number,
  settingObj: PropTypes.object,
  format: PropTypes.func,
  onCommit: PropTypes.func,
};

export default SizeInput;
