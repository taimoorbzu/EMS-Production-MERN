import express from "express";
import { protect } from "../middlewares/auth.middleware.js";
import restrictTo from "../middlewares/rbac.middleware.js";
import { createEmployee, getEmployee, updateEmployee, deleteEmployee } from "../controllers/employee.controller.js"

const router = express.Router();


//defining the routes
router.route("/").post(protect, restrictTo("admin", "hr"), createEmployee);
router.route("/:id").get(protect, restrictTo("admin", "manager", "hr", "employee"), getEmployee).patch(protect, restrictTo("admin", "hr"), updateEmployee).delete(protect, restrictTo("admin"), deleteEmployee);
export default router