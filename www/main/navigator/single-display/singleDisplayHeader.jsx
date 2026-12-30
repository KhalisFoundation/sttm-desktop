import React from 'react';
import { useStoreState, useStoreActions } from 'easy-peasy';
import ShabadHeader from '../shabad/ShabadHeader';
import MinimizeToggle from './MinimizeToggle';

export const singleDisplayHeader = () => {
  const { singleDisplayActiveTab, historyOrder, verseHistory } = useStoreState(
    (state) => state.navigator,
  );
  const { setHistoryOrder } = useStoreActions((state) => state.navigator);

  const getActiveTab = (tabName) => {
    let component;
    switch (tabName) {
      case 'search':
        component = 'Search';
        break;

      case 'shabad':
        component = '';

        break;

      case 'history':
        component = 'History';
        break;

      case 'other':
        component = 'Other';

        break;

      case 'announcement':
        component = 'Announcement';
        break;

      case 'dhan-guru':
        component = 'Dhan Guru';
        break;

      case 'favorite':
        component = 'Favorites';
        break;

      default:
        break;
    }
    return component;
  };

  return (
    <div className="header-controller">
      <span>{getActiveTab(singleDisplayActiveTab)}</span>
      {singleDisplayActiveTab === 'history' && verseHistory.length > 1 && (
        <div className="history-order">
          <div className="history-order-select">
            <label>Sort by: </label>
            <select
              value={historyOrder}
              onChange={(e) => {
                setHistoryOrder(e.target.value);
              }}
            >
              <option value="newest">Newest First</option>
              <option value="oldest">Oldest First</option>
            </select>
          </div>
        </div>
      )}
      {singleDisplayActiveTab === 'shabad' && <ShabadHeader />}
      <MinimizeToggle />
    </div>
  );
};
