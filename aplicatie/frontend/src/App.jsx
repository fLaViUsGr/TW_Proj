import { BrowserRouter, Routes, Route, Link } from "react-router-dom";
import OperatorPage from "./pages/Operator.jsx";
import AdminPage from "./pages/Admin.jsx";

export default function App() {
  return (
    <BrowserRouter>
      <div className="p-4">
        <nav className="mb-4 flex gap-4">
          <Link to="/" className="underline">Operator</Link>
          <Link to="/admin" className="underline">Admin</Link>
        </nav>
        <Routes>
          <Route path="/" element={<OperatorPage />} />
          <Route path="/admin" element={<AdminPage />} />
        </Routes>
      </div>
    </BrowserRouter>
  );
}
