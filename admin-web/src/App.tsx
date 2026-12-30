import { BrowserRouter } from "react-router-dom";
import { AuthProvider } from "./app/providers/AuthProvider";
import { AdminRouter } from "./app/router";

export function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <AdminRouter />
      </AuthProvider>
    </BrowserRouter>
  );
}

export default App;
