import React from 'react';
import './settingsSections.css';

export default function SettingsSectionTitle({
  icon,
  children,
  action,
}: {
  icon: React.ReactNode;
  children: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <div className='settings-section-title'>
      <span aria-hidden='true'>{icon}</span>
      <h3>{children}</h3>
      {action && <div className='settings-section-action'>{action}</div>}
    </div>
  );
}
