import { useEffect, useState } from 'react';

const { queue } = require('../../data-recording/uploads');

// The upload queue's status (data-recording/upload-queue.js): how many recordings are still only
// on this computer, when the last one went up, whether the second copy is failing.
export const useUploadStatus = () => {
  const [status, setStatus] = useState(queue.status());
  useEffect(() => {
    setStatus(queue.status());
    return queue.subscribe(setStatus);
  }, []);
  return status;
};
