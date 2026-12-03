import { Routes, Route, Navigate } from 'react-router-dom';

import ProtectedRoute from './ProtectedRoute';
import AdminLayout from '../layouts/AdminLayout';

// Authentication
import LoginPage from '../features/auth/LoginPage';

// Dashboard
import DashboardPage from '../features/dashboard/DashboardPage';

// Blood Requests
import ParentBloodRequestsManager from '../features/requests/ParentBloodRequestsManager';
import RequestPage from '../features/requests/RequestPage';

// Donor Management
import PendingDonorsPage from '../features/donors/PendingDonorsPage';
import DonorApplicationPage from '../features/donors/DonorApplicationPage';
import DonorAppointmentsPage from '../features/donors/DonorAppointmentsPage';
import DonorScreeningPage from '../features/donors/DonorScreeningPage';
import DonationsPage from '../features/donors/DonationsPage';
import DonorRecordsPage from '../features/donors/DonorRecordsPage';
import ArchivedDonors from '../pages/ArchivedDonors';

// Users
import UsersPage from '../features/users/UsersPage';

// Settings
import SettingsPage from '../features/settings/SettingsPage';

// Chat
import AdminChatListPage from '../features/chat/AdminChatListPage';
import AdminChatRoomPage from '../features/chat/AdminChatRoomPage';

// Announcements (under development; the original pages are commented out)
import AnnouncementsUnderDevelopment from '../features/announcements/AnnouncementsUnderDevelopment';
// import CreateAnnouncementPage from '../features/announcements/CreateAnnouncementPage';
// import PublishedAnnouncementsPage from '../features/announcements/PublishedAnnouncementsPage';
// import ArchivedAnnouncements from '../pages/ArchivedAnnouncements';

const AppRoutes = () => {
  return (
    <Routes>
      {/* Public Routes */}
      <Route path="/login" element={<LoginPage />} />

      {/* Protected Admin Routes */}
      <Route element={<ProtectedRoute />}>
        <Route element={<AdminLayout />}>
          {/* Dashboard */}
          <Route
            path="/"
            element={<DashboardPage />}
          />

          {/* Blood Requests */}
          <Route
            path="/blood-requests"
            element={<ParentBloodRequestsManager />}
          />

          {/* Archived requests are a tab of the list now. */}
          <Route
            path="/blood-requests/archive"
            element={<Navigate to="/blood-requests?tab=archived" replace />}
          />

          {/* One request on its own page. */}
          <Route
            path="/blood-requests/:requestId"
            element={<RequestPage />}
          />

          {/* Donor Management */}
          <Route
            path="/donors"
            element={<PendingDonorsPage />}
          />

          <Route
            path="/donors/applications/:donorId"
            element={<DonorApplicationPage />}
          />

          <Route
            path="/donors/appointments"
            element={<DonorAppointmentsPage />}
          />

          <Route
            path="/donors/screening"
            element={<DonorScreeningPage />}
          />

          <Route
            path="/donors/donations"
            element={<DonationsPage />}
          />

          <Route
            path="/donors/active"
            element={<DonorRecordsPage />}
          />

          <Route
            path="/donors/archive"
            element={<ArchivedDonors />}
          />

          {/* Users */}
          <Route
            path="/users"
            element={<UsersPage />}
          />

          {/* Settings (PRC-controlled values, e.g. donation interval) */}
          <Route
            path="/settings"
            element={<SettingsPage />}
          />

          {/* Chat */}
          <Route
            path="/chats"
            element={<AdminChatListPage />}
          />

          <Route
            path="/chat/:chatId"
            element={<AdminChatRoomPage />}
          />

          <Route
            path="/announcements/*"
            element={<AnnouncementsUnderDevelopment />}
          />

          {/* Announcements
          <Route
            path="/announcements"
            element={<CreateAnnouncementPage />}
          />

          <Route
            path="/announcements/published"
            element={<PublishedAnnouncementsPage />}
          />

          <Route
            path="/announcements/archive"
            element={<ArchivedAnnouncements />}
          /> */}

          {/* Unknown routes */}
          <Route
            path="*"
            element={<Navigate to="/" replace />}
          />
        </Route>
      </Route>
    </Routes>
  );
};

export default AppRoutes;