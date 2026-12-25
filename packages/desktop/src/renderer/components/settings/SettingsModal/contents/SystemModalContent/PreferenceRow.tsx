import '../../settingsSections.css';
/**
 * Copyright 2026 One Work
 */

import React from 'react';

/**
 * Preference row component
 * Displays a label and control in a unified horizontal layout
 */
const PreferenceRow: React.FC<{
  label: string;
  children: React.ReactNode;
  description?: string;
}> = ({ label, children, description }) => (
  <div className='settings-preference'>
    <div className='min-w-0'>
      <div className='text-14px text-t-primary font-medium'>{label}</div>
      {description && <div className='text-12px text-t-secondary mt-4px leading-19px'>{description}</div>}
    </div>
    <div className='settings-preference-control'>{children}</div>
  </div>
);

export default PreferenceRow;
