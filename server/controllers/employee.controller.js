import mongoose from "mongoose";
import AppError from "../utils/AppError.js";
import catchAsync from "../utils/catchAsync.js";
import Employee from "../models/Employee.model.js";
import Department from "../models/Department.model.js";
import User from "../models/User.model.js";

//Helpers
const ROLES = ["admin", "employee", "manager", "hr"];
const UPDATABLE_FIELDS = ["firstName", "lastName", "phone", "departmentId", "managerId", "jobTitle", "salary", "hireDate"];
const ADDRESS_FIELDS = ["street", "city", "state", "zipCode", "country"];

export const createEmployee = catchAsync(async (req, res, next) => {
    const body = req.body || {};
    const {
        email, password, role = "employee",
        employeeCode, firstName, lastName, phone,
        departmentId, managerId, jobTitle, salary, hireDate, address,
    } = body;

    // 1. Security guard: only admins can create admins
    if (!ROLES.includes(role)) {
        return next(new AppError("Invalid role.", 400));
    }

    if (role === "admin" && req.user.role !== "admin") {
        return next(new AppError("Only admins can create admin users.", 403));
    }

    // 2. Check the department exists
    if (!departmentId) return next(new AppError("Department is required.", 400));
    const department = await Department.exists({ _id: departmentId });
    if (!department) {
        return next(new AppError(`Department not found with id ${departmentId}`, 404));
    }

    // 4. Check the manager exists as an Employee (not a User)
    if (managerId) {
        const manager = await Employee.exists({ _id: managerId, deletedAt: null });
        if (!manager) {
            return next(new AppError(`Manager not found with id ${managerId}`, 404));
        }
    }

    // 5. Create the User
    const user = await User.create({ email, passwordHash: password, role });

    // 6. Create the Employee; if it fails, delete the User so nothing is orphaned
    let employee;
    try {
        employee = await Employee.create({
            userId: user._id,
            employeeCode,
            firstName,
            lastName,
            phone,
            departmentId,
            managerId: managerId || null,
            jobTitle,
            salary,
            hireDate,
            address,
        });
    } catch (err) {
        await User.deleteOne({ _id: user._id });
        return next(err);
    }

    // 7. Respond. user.toJSON() already removes passwordHash.
    res.status(201).json({
        status: "success",
        message: "Employee created successfully",
        data: { employee, user },
    });
});

// True if making `newManagerId` the manager of `employeeId` would create a loop (A -> B -> A)
const createsManagerLoop = async (employeeId, newManagerId) => {
    let currentId = newManagerId;
    for (let depth = 0; currentId && depth < 100; depth++) {
        if (String(currentId) === String(employeeId)) return true;
        const boss = await Employee.findById(currentId).select("managerId");
        currentId = boss?.managerId;
    }
    return false;
};

// ---------- GET /api/v1/employees/:id ----------

export const getEmployee = catchAsync(async (req, res, next) => {
    const { id } = req.params;

    const employee = await Employee.findById(id)
        .populate("userId", "email role isActive")
        .populate("departmentId", "name code")
        .populate("managerId", "firstName lastName employeeCode");

    if (!employee) {
        return next(new AppError(`Employee not found with id ${id}`, 404));
    }

    // Privacy: admin, hr and manager can view any employee.
    // A regular employee can view only their own profile (which includes their own salary).
    const isPrivileged = ["admin", "hr", "manager"].includes(req.user.role);
    const isOwnProfile = employee.userId && String(employee.userId._id) === String(req.user._id);

    if (!isPrivileged && !isOwnProfile) {
        return next(new AppError("You are not allowed to view this employee.", 403));
    }

    res.status(200).json({
        status: "success",
        data: { employee },
    });
});

// ---------- PATCH /api/v1/employees/:id ----------

export const updateEmployee = catchAsync(async (req, res, next) => {
    const { id } = req.params;
    const body = req.body || {};

    // 1. Whitelist: copy only allowed fields. userId and deletedAt can never be changed here.
    const updates = {};
    for (const key of UPDATABLE_FIELDS) {
        if (body[key] !== undefined) updates[key] = body[key];
    }

    // Address: update only the parts that were sent, so the other parts are kept
    if (body.address && typeof body.address === "object") {
        for (const key of ADDRESS_FIELDS) {
            if (req.body.address[key] !== undefined) {
                updates[`address.${key}`] = req.body.address[key];
            }
        }
    }

    if (Object.keys(updates).length === 0) {
        return next(new AppError("No valid fields provided to update.", 400));
    }

    // 2. Validate a new department
    if (updates.departmentId !== undefined) {
        const department = await Department.findById(updates.departmentId).select("_id");
        if (!department) {
            return next(new AppError(`Department not found with id ${updates.departmentId}`, 404));
        }
    }

    // 3. Validate a new manager (null is allowed: it removes the manager)
    if (updates.managerId === "") updates.managerId = null;
    if (updates.managerId) {
        if (String(updates.managerId) === String(id)) {
            return next(new AppError("An employee cannot report to themselves.", 400));
        }
        const manager = await Employee.findById(updates.managerId).select("_id");
        if (!manager) {
            return next(new AppError(`Manager not found with id ${updates.managerId}`, 404));
        }
        if (await createsManagerLoop(id, updates.managerId)) {
            return next(new AppError("This change would create a reporting loop.", 400));
        }
    }

    // 4. Update. runValidators applies the schema rules (required, min, enum...) to the new values.
    const employee = await Employee.findByIdAndUpdate(id, updates, { new: true, runValidators: true })
        .populate("departmentId", "name code")
        .populate("managerId", "firstName lastName employeeCode");

    if (!employee) {
        return next(new AppError(`Employee not found with id ${id}`, 404));
    }

    res.status(200).json({
        status: "success",
        message: "Employee updated successfully",
        data: { employee },
    });
});

// ---------- DELETE /api/v1/employees/:id ----------

export const deleteEmployee = catchAsync(async (req, res, next) => {
    const { id } = req.params;
    const existing = await Employee.findById(id);
    if (!existing) {
        return next(new AppError(`Employee not found with id ${id}`, 404));
    }

    // Safety: stop an admin from deactivating their own login by accident
    if (String(existing.userId) === String(req.user._id)) {
        return next(new AppError("You cannot delete your own employee record.", 400));
    }

    // 1. Soft delete. The find hook hides deleted records, so a second delete returns 404.
    await Employee.findByIdAndUpdate(id, { deletedAt: new Date() });

    // 2. Deactivate the linked login so existing tokens stop working
    await User.findByIdAndUpdate(existing.userId, { isActive: false });

    // 3. Cleanup: remove this person as department head
    await Department.updateMany({ headId: existing._id }, { headId: null });

    // 4. Cleanup: direct reports who are still active lose their manager
    await Employee.updateMany(
        { managerId: existing._id, deletedAt: null },
        { managerId: null }
    );

    res.status(200).json({
        status: "success",
        message: "Employee deleted successfully",
    });
});